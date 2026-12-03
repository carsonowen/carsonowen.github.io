/**
 * Pure parsers for store product pages. No I/O here (see stores.ts), so every
 * rule is unit-tested against fixture text.
 */

import type { DropDraft, DropStatus, PurchaseLimit, PurchaseLimitScope, Release } from '../src/types';

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>', '&ndash;': '–', '&mdash;': '—' };

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|div|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e.toLowerCase()] ?? ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .trim();
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const NUM = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)';
const toNum = (s: string) => NUMBER_WORDS[s.toLowerCase()] ?? Number.parseInt(s, 10);

const SCOPE_WORDS = 'customer|household|order|person|account|address|buyer|transaction|cart';
const SCOPE_MAP: Record<string, PurchaseLimitScope> = {
  customer: 'customer', person: 'customer', buyer: 'customer',
  household: 'household', address: 'household',
  order: 'order', transaction: 'order', cart: 'order',
  account: 'account',
};

/** Store purchase limits are small; anything bigger is probably a pressing size. */
const MAX_PLAUSIBLE_LIMIT = 20;

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Purchase limits
// ---------------------------------------------------------------------------

/**
 * Find a "limit N per customer"-style rule in product text.
 * Returns null when nothing convincing is found (which is NOT "no limit").
 */
export function parsePurchaseLimit(text: string): PurchaseLimit | null {
  // 1. "<N> per <scope>" / "<N> copies per household" / "2/customer"
  const perScope = new RegExp(
    `\\b${NUM}\\s*(?:copies|copy|units?|items?|records?|lps?|pieces?|pcs)?\\s*(?:per|\\/|a|each)\\s*(${SCOPE_WORDS})\\b`,
    'i',
  );
  // 2. "limit 2", "limit: 2", "max 1", "maximum of 4", "only 2 allowed" (scope optional)
  const keyword = new RegExp(`\\b(?:limit|max(?:imum)?|only)\\b\\s*(?:of|is|to|:)?\\s*${NUM}\\b`, 'i');
  const scopeAnywhere = new RegExp(`\\b(${SCOPE_WORDS})s?\\b`, 'i');

  for (const s of sentences(text)) {
    // "limited edition of 500" / "limited to 300 copies" describe the pressing, not a cart rule.
    if (/\blimited\s+(edition|run|pressing)\b/i.test(s) && !/\bper\b/i.test(s)) continue;

    const m1 = perScope.exec(s);
    if (m1) {
      const max = toNum(m1[1]!);
      if (max >= 1 && max <= MAX_PLAUSIBLE_LIMIT) {
        return { max, scope: SCOPE_MAP[m1[2]!.toLowerCase()] ?? 'order', source: 'parsed', evidence: s.slice(0, 200) };
      }
    }
    const m2 = keyword.exec(s);
    if (m2 && /\b(limit|max|maximum|per|allowed|purchase|order|customer|household)\b/i.test(s)) {
      const max = toNum(m2[1]!);
      // "only 300 made" is a pressing size; "only 2 per" was caught above.
      if (/^only$/i.test(s.slice(m2.index, m2.index + 4)) && !/\b(allowed|purchase|order|customer|household|per)\b/i.test(s)) continue;
      if (max >= 1 && max <= MAX_PLAUSIBLE_LIMIT) {
        const scope = scopeAnywhere.exec(s)?.[1]?.toLowerCase();
        return { max, scope: (scope && SCOPE_MAP[scope]) || 'order', source: 'parsed', evidence: s.slice(0, 200) };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pressing size
// ---------------------------------------------------------------------------

export function parsePressingSize(text: string): number | null {
  const patterns = [
    /\b(?:limited\s+to|edition\s+of|pressing\s+of|run\s+of|numbered\s+(?:out\s+)?of|only)\s+([\d,]{3,6})\b/i,
    /\b([\d,]{3,6})\s+(?:copies|units|pressed|made|worldwide)\b/i,
    /\/\s*([\d,]{3,6})\b(?=\s*(?:copies|numbered|hand-numbered|[.,;)\]]|$))/im,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) {
      const n = Number.parseInt(m[1]!.replace(/,/g, ''), 10);
      if (n >= 100 && n <= 50_000) return n;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Product titles
// ---------------------------------------------------------------------------

const FORMAT_NOISE = /\b(\d+\s*x\s*)?(2LP|3LP|LP|12"|12 inch|7"|10"|vinyl|record|album)\b/gi;
const VARIANT_HINT = /\b(vinyl|colou?r|splatter|marble|swirl|clear|transparent|translucent|opaque|edition|exclusive|variant|pressing|picture disc|zoetrope|glow|smoke|galaxy|half|\d+g)\b/i;

export function parseProductTitle(title: string, vendor: string | null): { artist: string; title: string; variant: string; guessed: boolean } {
  let rest = title.trim();
  let variant = '';
  // Variant: last parenthetical/bracket that looks like a variant, or the part after " | ".
  const groups = [...rest.matchAll(/[([]([^)\]]+)[)\]]/g)];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i]!;
    if (VARIANT_HINT.test(g[1]!)) {
      variant = g[1]!.trim();
      rest = (rest.slice(0, g.index) + rest.slice(g.index! + g[0].length)).trim();
      break;
    }
  }
  if (!variant && rest.includes(' | ')) {
    const [head, ...tail] = rest.split(' | ');
    rest = head!.trim();
    variant = tail.join(' | ').trim();
  }
  variant = variant.replace(FORMAT_NOISE, (m) => (/vinyl/i.test(m) ? '' : m)).replace(/\s{2,}/g, ' ').trim();
  rest = rest.replace(FORMAT_NOISE, '').replace(/\s{2,}/g, ' ').replace(/[\s:–—-]+$/, '').trim();

  const split = rest.split(/\s+[–—-]\s+/);
  if (split.length >= 2) {
    return { artist: split[0]!.trim(), title: split.slice(1).join(' - ').trim(), variant, guessed: false };
  }
  return { artist: (vendor ?? '').trim(), title: rest, variant, guessed: true };
}

// ---------------------------------------------------------------------------
// Whole products
// ---------------------------------------------------------------------------

interface ProductFacts {
  title: string;
  vendor: string | null;
  descriptionText: string;
  tags: string[];
  price: number | null;
  available: boolean | null;
  storeName: string;
  storeUrl: string;
  explicitLimit?: PurchaseLimit | null;
  publishedAt?: string | null;
}

function toDraft(f: ProductFacts): DropDraft {
  const warnings: string[] = [];
  const t = parseProductTitle(f.title, f.vendor);
  if (t.guessed) warnings.push('Artist/title split was guessed from the product title. Check it.');
  if (!t.variant) warnings.push('No variant found in the title. Add it if this is a colourway.');
  const haystack = [f.title, f.descriptionText, f.tags.join('. ')].join('\n');
  const purchaseLimit = f.explicitLimit ?? parsePurchaseLimit(haystack);
  if (!purchaseLimit) warnings.push('No purchase limit found on the page. That doesn\'t mean there isn\'t one.');
  const pressingSize = parsePressingSize(haystack);
  if (pressingSize === null) warnings.push('Pressing size not found.');
  if (f.price === null) warnings.push('Price not found.');
  warnings.push('Drop time can\'t be read from a product page. Set it.');
  const status: DropStatus = f.available === false ? 'sold-out' : 'live';
  const release: Release = {
    artist: t.artist,
    title: t.title,
    label: f.vendor && f.vendor !== t.artist ? f.vendor : '',
    variant: t.variant,
    pressingSize,
    releaseDate: (f.publishedAt ?? new Date().toISOString()).slice(0, 10),
    discogsReleaseId: null,
    discogsMasterId: null,
  };
  return { release, retailPrice: f.price, storeName: f.storeName, storeUrl: f.storeUrl, dropTime: null, status, purchaseLimit, warnings };
}

const storeNameFromUrl = (url: string) => new URL(url).hostname.replace(/^www\./, '');

/** Shopify `/products/<handle>.js`: prices in cents, has `available`. */
export function parseShopifyProductJs(js: unknown, url: string): DropDraft {
  const p = js as {
    title: string; vendor?: string; description?: string; tags?: string[] | string; price?: number;
    available?: boolean; published_at?: string;
    variants?: { price?: number; available?: boolean; quantity_rule?: { max?: number | null } }[];
  };
  const v = p.variants?.find((x) => x.available) ?? p.variants?.[0];
  const ruleMax = p.variants?.map((x) => x.quantity_rule?.max).find((m): m is number => typeof m === 'number' && m > 0);
  const cents = v?.price ?? p.price;
  return toDraft({
    title: p.title,
    vendor: p.vendor ?? null,
    descriptionText: htmlToText(p.description ?? ''),
    tags: Array.isArray(p.tags) ? p.tags : typeof p.tags === 'string' ? p.tags.split(',') : [],
    price: typeof cents === 'number' ? Math.round(cents) / 100 : null,
    available: typeof p.available === 'boolean' ? p.available : (v?.available ?? null),
    storeName: storeNameFromUrl(url),
    storeUrl: url,
    explicitLimit: ruleMax
      ? { max: ruleMax, scope: 'order', source: 'parsed', evidence: `Store's Shopify quantity rule: max ${ruleMax} per order` }
      : null,
    publishedAt: p.published_at ?? null,
  });
}

/** Shopify `/products/<handle>.json`: prices as strings, no `available`. */
export function parseShopifyProductJson(json: unknown, url: string): DropDraft {
  const p = (json as { product: { title: string; vendor?: string; body_html?: string; tags?: string; published_at?: string; variants?: { price?: string }[] } }).product;
  const price = p.variants?.[0]?.price ? Number.parseFloat(p.variants[0].price) : null;
  return toDraft({
    title: p.title,
    vendor: p.vendor ?? null,
    descriptionText: htmlToText(p.body_html ?? ''),
    tags: (p.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean),
    price: Number.isFinite(price) ? price : null,
    available: null,
    storeName: storeNameFromUrl(url),
    storeUrl: url,
    publishedAt: p.published_at ?? null,
  });
}

/** Any other store: schema.org Product JSON-LD + OpenGraph + page text. */
export function parseHtmlProduct(html: string, url: string): DropDraft {
  let name: string | null = null;
  let price: number | null = null;
  let available: boolean | null = null;
  let brand: string | null = null;
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(m[1]!) as unknown;
      const nodes: unknown[] = Array.isArray(data) ? data : [data, ...(((data as { '@graph'?: unknown[] })['@graph']) ?? [])];
      for (const n of nodes) {
        const node = n as { '@type'?: string | string[]; name?: string; brand?: { name?: string } | string; offers?: unknown };
        const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
        if (!types.includes('Product')) continue;
        name ??= node.name ?? null;
        brand ??= typeof node.brand === 'string' ? node.brand : (node.brand?.name ?? null);
        const offers = (Array.isArray(node.offers) ? node.offers : [node.offers]) as { price?: string | number; lowPrice?: string | number; availability?: string }[];
        const o = offers.find(Boolean);
        if (o) {
          const raw = o.price ?? o.lowPrice;
          const n2 = typeof raw === 'number' ? raw : raw ? Number.parseFloat(raw) : Number.NaN;
          if (Number.isFinite(n2)) price ??= n2;
          if (o.availability) available ??= !/OutOfStock|SoldOut|Discontinued/i.test(o.availability);
        }
      }
    } catch {
      /* malformed JSON-LD: ignore */
    }
  }
  const meta = (prop: string) =>
    new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i').exec(html)?.[1] ?? null;
  name ??= meta('og:title') ?? /<title>([^<]+)<\/title>/i.exec(html)?.[1]?.trim() ?? 'Unknown product';
  const site = meta('og:site_name');
  return toDraft({
    title: htmlToText(name),
    vendor: brand,
    descriptionText: htmlToText(html),
    tags: [],
    price,
    available,
    storeName: site ?? storeNameFromUrl(url),
    storeUrl: url,
  });
}

/** `https://shop.com/products/foo?variant=1` → `https://shop.com/products/foo`, else null. */
export function shopifyProductBase(url: string): string | null {
  const u = new URL(url);
  const m = /^(.*\/products\/[^/?#.]+)/.exec(u.pathname);
  return m ? `${u.origin}${m[1]}` : null;
}

/**
 * Which products in a store feed are records, and which of their variants.
 * Pure and table-driven: when it gets something wrong, adjust the term lists
 * below. The Sources page lists everything filtered out with the reason, and
 * vinylFilter.test.ts pins the current behaviour against fixture products.
 *
 * Order of checks:
 *  1. Clothing sizes (S/M/L…) or a strong merch word in the title/type → out.
 *     "LP + Hoodie Bundle" is out too: a bundle's price isn't a record's price.
 *  2. Variants that name a record format (a "Format: Vinyl / CD" picker) → keep
 *     just those variants.
 *  3. A record term in the title or product type → keep (minus variants that
 *     name another format). If it also names another format (CD + LP) → out.
 *  4. A record term only in the tags → keep.
 *  5. Otherwise out, with what it looked like instead.
 */

import type { ShopifyProduct, ShopifyVariant } from './shopifyFeed';

/** Terms that mean "this is a record". */
export const VINYL_TERMS: readonly RegExp[] = [
  /\bvinyl\b/i,
  /\b(?:\d\s*[x×-]?\s*)?LPs?\b/i, // LP, 2LP, 2xLP, 2-LP, LPs
  /\b(?:double|triple)\s+album\b/i,
  /\b(?:7|10|12)\s*(?:"|”|″|''|-?\s*inch(?:es)?\b|in\.)/i, // 7", 12-inch, 10 inch
  /\bpicture\s+disc\b/i,
  /\b(?:33|45)\s*(?:rpm|⅓)/i,
  /\btest\s+pressing\b/i,
  /\bzoetrope\b/i,
];

/** Record formats that aren't vinyl. */
export const OTHER_FORMATS: readonly (readonly [RegExp, string])[] = [
  [/\bCDs?\b|\bcompact\s+disc\b/i, 'CD'],
  [/\bcassettes?\b|\btapes?\b/i, 'cassette'],
  [/\b(?:digital(?:\s+album)?|mp3|flac|download)\b/i, 'digital'],
  [/\b(?:blu-?ray|dvd)\b/i, 'video'],
  [/\b8-?track\b/i, '8-track'],
];

/**
 * Merch words that exclude a product even when it also says "vinyl"
 * ("Vinyl Tote", "LP + Tee Bundle", "Slipmat"). Kept to words that don't turn
 * up in album titles: "rings", "toys" or "tickets" would catch real records.
 */
export const STRONG_MERCH =
  /\b(t-?shirts?|tees?|long\s?sleeves?|hoodies?|crew\s?necks?|sweat\s?shirts?|sweatpants|joggers|beanies?|socks|totes?|slipmats?|mugs?|keychains?|enamel\s+pins?|turntables?|record\s+(?:bags?|crates?|cleaners?|brush(?:es)?|storage)|cleaning\s+kits?|phone\s?cases?|bandanas?|blankets?)\b/i;

/** Only used to label products that had no record term at all. */
const WEAK_MERCH =
  /\b(posters?|prints?|lithographs?|stickers?|pins?|patch(?:es)?|hats?|caps?|bags?|books?|zines?|tickets?|gift\s?cards?|candles?|necklaces?|bracelets?|jewel(?:le)?ry|plush(?:ies)?)\b/i;

const APPAREL_SIZE = /^(xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl|small|medium|large|x-large|xx-large|youth\b.*)$/i;

export interface VinylVerdict {
  readonly keep: boolean;
  /** The variants that are records (empty when keep is false). */
  readonly vinylVariantIds: readonly number[];
  readonly reason: string;
}

const isVinyl = (text: string) => VINYL_TERMS.some((re) => re.test(text));
const otherFormat = (text: string) => OTHER_FORMATS.find(([re]) => re.test(text))?.[1] ?? null;
const variantText = (v: ShopifyVariant) => [v.title, v.option1, v.option2, v.option3].filter(Boolean).join(' / ');
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Drop the vendor (usually the artist) from the title, so "Cassette Weather - Rewind Forecast LP" isn't a cassette. */
const withoutVendor = (title: string, vendor: string) =>
  vendor.trim().length >= 3 ? title.replace(new RegExp(escapeRe(vendor.trim()), 'gi'), ' ') : title;

export function classifyProduct(p: ShopifyProduct): VinylVerdict {
  const out = (reason: string): VinylVerdict => ({ keep: false, vinylVariantIds: [], reason });
  const keep = (ids: readonly number[], reason: string): VinylVerdict =>
    ids.length ? { keep: true, vinylVariantIds: ids, reason } : out(`${reason}, but no variant left after removing other formats`);
  const head = `${withoutVendor(p.title, p.vendor)} | ${p.productType}`;

  // 1. Clothing and merch.
  const sized = p.options.some((o) => /^size$/i.test(o.name.trim()) && o.values.some((v) => APPAREL_SIZE.test(v.trim())));
  if (sized) return out('merch: has clothing sizes');
  const merch = STRONG_MERCH.exec(head)?.[1];
  if (merch) return out(isVinyl(head) ? `merch or bundle: "${merch}" alongside a record term` : `merch ("${merch}")`);

  // 2. Format chosen per variant.
  const vinylVariants = p.variants.filter((v) => isVinyl(variantText(v)));
  if (vinylVariants.length) {
    return keep(vinylVariants.map((v) => v.id), `vinyl variants: ${vinylVariants.length} of ${p.variants.length}`);
  }
  const nonRecordVariant = (v: ShopifyVariant) => otherFormat(variantText(v)) !== null || STRONG_MERCH.test(variantText(v));
  const remaining = p.variants.filter((v) => !nonRecordVariant(v)).map((v) => v.id);

  // 3. Title / product type.
  const other = otherFormat(head);
  if (isVinyl(head)) {
    if (other) return out(`bundle: record + ${other}`);
    return keep(remaining, 'record term in title or type');
  }
  if (other) return out(`other format: ${other}`);

  // 4. Tags.
  if (p.tags.some(isVinyl)) return keep(remaining, 'record term in tags');

  // 5. Nothing says record.
  const looks = WEAK_MERCH.exec(head)?.[1] ?? (p.productType ? `type "${p.productType}"` : null);
  return out(`no record term${looks ? ` (looks like ${looks})` : ''}`);
}

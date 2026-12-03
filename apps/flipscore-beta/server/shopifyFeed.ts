/**
 * The public Shopify storefront feed: `/products.json?limit=250&page=N`.
 * Shapes and a defensive page parser. Pure.
 */

export interface ShopifyVariant {
  readonly id: number;
  readonly title: string;
  readonly option1: string | null;
  readonly option2: string | null;
  readonly option3: string | null;
  readonly price: number;
  readonly available: boolean;
}

export interface ShopifyProduct {
  readonly id: number;
  readonly title: string;
  readonly handle: string;
  readonly bodyHtml: string;
  readonly vendor: string;
  readonly productType: string;
  readonly tags: readonly string[];
  readonly publishedAt: string | null;
  readonly options: readonly { name: string; values: readonly string[] }[];
  readonly variants: readonly ShopifyVariant[];
}

export const FEED_PAGE_SIZE = 250;

export class NotAShopifyFeed extends Error {
  constructor(detail: string) {
    super(`Not a Shopify product feed (${detail}). Run npm run verify-sources.`);
    this.name = 'NotAShopifyFeed';
  }
}

type Obj = Record<string, unknown>;
const s = (v: unknown) => (typeof v === 'string' ? v : '');
const sn = (v: unknown) => (typeof v === 'string' ? v : null);

function toVariant(v: Obj): ShopifyVariant | null {
  if (typeof v.id !== 'number') return null;
  const price = typeof v.price === 'number' ? v.price : Number.parseFloat(s(v.price));
  return {
    id: v.id,
    title: s(v.title),
    option1: sn(v.option1),
    option2: sn(v.option2),
    option3: sn(v.option3),
    price: Number.isFinite(price) ? Math.round(price * 100) / 100 : 0,
    // The storefront feed includes `available`; treat a missing one as unknown → false.
    available: v.available === true,
  };
}

function toProduct(p: Obj): ShopifyProduct | null {
  if (typeof p.id !== 'number' || typeof p.title !== 'string') return null;
  const tags = Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === 'string') : s(p.tags).split(',');
  return {
    id: p.id,
    title: p.title,
    handle: s(p.handle),
    bodyHtml: s(p.body_html),
    vendor: s(p.vendor),
    productType: s(p.product_type),
    tags: tags.map((t) => t.trim()).filter(Boolean),
    publishedAt: sn(p.published_at),
    options: Array.isArray(p.options)
      ? (p.options as Obj[]).map((o) => ({ name: s(o.name), values: Array.isArray(o.values) ? o.values.map(String) : [] }))
      : [],
    variants: Array.isArray(p.variants) ? (p.variants as Obj[]).map(toVariant).filter((v): v is ShopifyVariant => v !== null) : [],
  };
}

/** Parse one page of /products.json. Throws NotAShopifyFeed on anything else. */
export function parseProductsPage(body: string): ShopifyProduct[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new NotAShopifyFeed(/^\s*</.test(body) ? 'got an HTML page, possibly a bot challenge' : 'response is not JSON');
  }
  const list = (data as { products?: unknown } | null)?.products;
  if (!Array.isArray(list)) throw new NotAShopifyFeed('no "products" array');
  return (list as Obj[]).map(toProduct).filter((p): p is ShopifyProduct => p !== null);
}

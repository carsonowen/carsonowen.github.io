/**
 * Import a drop from a store product URL. One page fetch per user action, no
 * crawling. Shopify stores (most indie record shops) expose a product JSON at
 * `<product-url>.js`; anything else falls back to the page's schema.org data.
 *
 * Purchasing is explicitly out of scope: this reads the product page only.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { DropDraft } from '../src/types';
import type { ServerConfig } from './config';
import type { Store } from './db';
import { RateLimitedClient, type FetchLike } from './httpClient';
import { parseHtmlProduct, parseShopifyProductJs, parseShopifyProductJson, shopifyProductBase } from './storeParse';

const PRIVATE_V4 = [/^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return PRIVATE_V4.some((re) => re.test(ip));
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('::ffff:127.') || v6.startsWith('::ffff:10.') || v6.startsWith('::ffff:192.168.');
}

/**
 * Reject URLs that point inside your network. Matters as soon as this server
 * is reachable by anyone but you. (Does not defend against DNS rebinding.)
 */
export async function assertPublicHttpUrl(raw: string, allowPrivate = false): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('That is not a valid URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http(s) URLs can be imported.');
  if (allowPrivate) return url;
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(url.hostname)) throw new Error('Local addresses cannot be imported.');
  const addrs = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true });
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error('Private network addresses cannot be imported.');
  return url;
}

export class StoreImporter {
  private readonly http: RateLimitedClient;

  constructor(
    private readonly config: ServerConfig,
    store: Store,
    fetchImpl: FetchLike,
  ) {
    this.http = new RateLimitedClient('stores', store, fetchImpl, config.throttle ? 1_000 : 0);
  }

  private headers() {
    return { 'User-Agent': this.config.userAgent, Accept: 'application/json, text/html;q=0.9' };
  }

  async importUrl(raw: string): Promise<DropDraft> {
    const url = await assertPublicHttpUrl(raw, this.config.allowPrivateUrls);
    const shopify = shopifyProductBase(url.toString());
    if (shopify) {
      try {
        const js = await this.http.json<unknown>(`${shopify}.js`, { headers: this.headers() });
        return parseShopifyProductJs(js, shopify);
      } catch {
        try {
          const json = await this.http.json<unknown>(`${shopify}.json`, { headers: this.headers() });
          return parseShopifyProductJson(json, shopify);
        } catch {
          /* fall through to HTML */
        }
      }
    }
    const html = await this.http.text(url.toString(), { headers: this.headers() });
    return parseHtmlProduct(html, url.toString());
  }
}

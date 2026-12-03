/**
 * eBay adapter. https://developer.ebay.com/api-docs/buy/static/buy-overview.html
 *
 * - Browse API (item_summary/search): ACTIVE listings. Needs an app keyset
 *   (client id + secret) and an application token (client-credentials grant).
 * - Marketplace Insights API (item_sales/search): SOLD items, last 90 days.
 *   Limited release: eBay must approve your app. Off unless
 *   EBAY_INSIGHTS_ENABLED=true.
 */

import type { Comparable, ComparableSale, Release } from '../src/types';
import type { ServerConfig } from './config';
import type { Store } from './db';
import { RateLimitedClient, type FetchLike } from './httpClient';

const API = 'https://api.ebay.com';
/** eBay category: Music > Records. TODO(verify) for non-US marketplaces. */
export const EBAY_RECORDS_CATEGORY = '176985';
const SCOPE_BASE = 'https://api.ebay.com/oauth/api_scope';
const SCOPE_INSIGHTS = 'https://api.ebay.com/oauth/api_scope/buy.marketplace.insights';
const HOUR = 3_600_000;

/** Listings that aren't the record itself. */
const NOT_THE_RECORD = /\b(cd|cassette|tape|poster|shirt|tee|hoodie|lot of|bundle|signed|autograph|test pressing|slipmat|print|8-track|minidisc|digital)\b/i;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Does a listing title plausibly refer to this release? */
export function titleMatches(listingTitle: string, release: Pick<Release, 'artist' | 'title'>): boolean {
  if (NOT_THE_RECORD.test(listingTitle)) return false;
  const t = ` ${norm(listingTitle)} `;
  const words = (s: string) => norm(s).split(' ').filter((w) => w.length > 2 && !['the', 'and'].includes(w));
  const need = [...words(release.artist), ...words(release.title)];
  return need.length > 0 && need.every((w) => t.includes(` ${w} `));
}

interface RawSummary { title: string; price?: { value: string; currency: string }; itemWebUrl?: string; condition?: string }
interface RawSale { title: string; lastSoldPrice?: { value: string; currency: string }; lastSoldDate?: string; totalSoldQuantity?: number }

export class EbayClient {
  private readonly http: RateLimitedClient;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: ServerConfig,
    store: Store,
    fetchImpl: FetchLike,
  ) {
    this.http = new RateLimitedClient('ebay', store, fetchImpl, config.throttle ? 250 : 0);
  }

  get enabled() {
    return Boolean(this.config.ebayClientId && this.config.ebayClientSecret);
  }
  get soldData() {
    return this.enabled && this.config.ebayInsightsEnabled;
  }

  private async appToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const basic = Buffer.from(`${this.config.ebayClientId}:${this.config.ebayClientSecret}`).toString('base64');
    const scopes = [SCOPE_BASE, ...(this.config.ebayInsightsEnabled ? [SCOPE_INSIGHTS] : [])].join(' ');
    const raw = await this.http.json<{ access_token: string; expires_in: number }>(`${API}/identity/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=client_credentials&scope=${encodeURIComponent(scopes)}`,
    });
    this.token = { value: raw.access_token, expiresAt: Date.now() + raw.expires_in * 1000 };
    return raw.access_token;
  }

  private async get<T>(path: string, ttlMs: number): Promise<T> {
    const token = await this.appToken();
    return this.http.json<T>(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': this.config.ebayMarketplace, Accept: 'application/json' },
      ttlMs,
      cacheKey: path,
    });
  }

  /** Active fixed-price listings matching the release. Prices only, no URLs stored. */
  async activeListings(release: Release): Promise<ComparableSale[]> {
    const q = encodeURIComponent(`${release.artist} ${release.title} vinyl`);
    const r = await this.get<{ itemSummaries?: RawSummary[] }>(
      `/buy/browse/v1/item_summary/search?q=${q}&category_ids=${EBAY_RECORDS_CATEGORY}&filter=buyingOptions:{FIXED_PRICE}&limit=50`,
      6 * HOUR,
    );
    const today = new Date().toISOString().slice(0, 10);
    return (r.itemSummaries ?? [])
      .filter((i) => i.price?.currency === 'USD' && titleMatches(i.title, release))
      .map((i) => ({ date: today, price: Number.parseFloat(i.price!.value), platform: 'ebay' as const, kind: 'asking' as const, condition: i.condition }))
      .filter((s) => Number.isFinite(s.price) && s.price > 0);
  }

  /** Sold items, last ~90 days (Marketplace Insights). */
  async soldItems(release: Release): Promise<ComparableSale[]> {
    if (!this.soldData) return [];
    const q = encodeURIComponent(`${release.artist} ${release.title} vinyl`);
    const r = await this.get<{ itemSales?: RawSale[] }>(
      `/buy/marketplace_insights/v1_beta/item_sales/search?q=${q}&category_ids=${EBAY_RECORDS_CATEGORY}&limit=50`,
      12 * HOUR,
    );
    return (r.itemSales ?? [])
      .filter((i) => i.lastSoldPrice?.currency === 'USD' && titleMatches(i.title, release))
      .map((i) => ({
        date: (i.lastSoldDate ?? new Date().toISOString()).slice(0, 10),
        price: Number.parseFloat(i.lastSoldPrice!.value),
        platform: 'ebay' as const,
        kind: 'sold' as const,
      }))
      .filter((s) => Number.isFinite(s.price) && s.price > 0);
  }

  /**
   * One comparable built from eBay results for the album. eBay titles rarely
   * pin down the exact variant, so similarity is modest.
   */
  async comparable(release: Release): Promise<Comparable | null> {
    const [sold, asking] = await Promise.all([this.soldItems(release), this.activeListings(release)]);
    const sales = [...sold, ...asking.slice(0, 15)];
    if (!sales.length) return null;
    return {
      release: { ...release, variant: 'eBay matches for this album (any variant)', pressingSize: null, discogsReleaseId: null },
      retailPrice: null,
      similarity: 0.5,
      sales,
      market: null,
      url: null,
    };
  }
}

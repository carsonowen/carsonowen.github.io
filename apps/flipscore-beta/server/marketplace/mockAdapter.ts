/**
 * A marketplace adapter over the recorded-shape Discogs fixtures in
 * server/fixtures/discogs/. No network. Use it to try the listings flow on the
 * live server without a token: FLIPSCORE_MARKETPLACE=mock.
 *
 * Writes are only ever dry runs here (the listings service runs it in "demo"
 * write mode), so nothing it returns pretends to be a real Discogs response.
 */

import inventory1 from '../fixtures/discogs/inventory-page-1.json';
import inventory2 from '../fixtures/discogs/inventory-page-2.json';
import market from '../fixtures/discogs/market.json';
import orders from '../fixtures/discogs/orders-page-1.json';
import type { ListingDraft, MarketItem, MarketListing, MarketSignals, Release, WriteResult } from '../../src/types';
import { editRefusal, listingValueProblems } from '../../src/lib/grades';
import { applyPatch, valuesOf, type Fee, type ListingPatch, type MarketOrder, type MarketplaceAdapter, type UpdateOptions, type WriteOptions } from './adapter';
import { createBody, editBody, SELLER_SETTINGS_NOTE, toEstimates, toMarketListing, type RawListing } from './discogs/adapter';
import { FEE_SCHEDULES } from '../../src/lib/feeSchedules';
import { feeLines } from '../../src/lib/economics';

type MarketEntry = {
  price_suggestions?: Record<string, { value: number; currency: string }>;
  price_suggestions_error?: { status: number; body: unknown };
  stats: { lowest_price: { value: number; currency: string } | null; num_for_sale: number | null; blocked_from_sale?: boolean };
  release: { community?: { have?: number; want?: number } };
};

const illustrative = (path: string, body: unknown) => ({
  method: 'POST' as const,
  url: `https://api.discogs.com${path}`,
  headers: { Authorization: '(mock adapter: nothing is sent)', 'Content-Type': 'application/json' },
  body,
});

export class MockAdapter implements MarketplaceAdapter {
  readonly id = 'discogs' as const;
  readonly label = 'Discogs (mock fixtures)';
  readonly feeComponentKey = 'discogs-selling-fee';
  lastImportPages = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  itemIdFor(release: Release): string | null {
    return release.discogsReleaseId ? String(release.discogsReleaseId) : null;
  }

  readiness(): string | null {
    return null;
  }

  async importListings(): Promise<MarketListing[]> {
    this.lastImportPages = 2;
    return [...(inventory1.listings as RawListing[]), ...(inventory2.listings as RawListing[])].map(toMarketListing);
  }

  async getMarketSignals(item: MarketItem): Promise<MarketSignals> {
    const m = (market as unknown as Record<string, MarketEntry | undefined>)[item.itemId];
    if (!m) throw new Error(`no fixture market data for release ${item.itemId}`);
    return {
      marketplace: 'discogs', itemId: item.itemId, fetchedAt: this.now().toISOString(),
      estimates: m.price_suggestions ? toEstimates(m.price_suggestions) : null,
      estimatesUnavailable: m.price_suggestions_error ? SELLER_SETTINGS_NOTE : null,
      lowestListed: m.stats.lowest_price ? { price: m.stats.lowest_price.value, currency: m.stats.lowest_price.currency, condition: null } : null,
      numForSale: m.stats.num_for_sale ?? (m.stats.lowest_price === null ? 0 : null),
      blockedFromSale: m.stats.blocked_from_sale === true,
      have: m.release.community?.have ?? null,
      want: m.release.community?.want ?? null,
    };
  }

  async feeFor(price: number, currency: string): Promise<Fee> {
    // The fixtures don't hold a fee for every price, so mirror the schedule (and say so).
    const line = feeLines({ salePrice: price, platform: 'discogs', feeSchedule: FEE_SCHEDULES.discogs }).find((l) => l.key === this.feeComponentKey);
    return { amount: line?.amount ?? 0, currency, covers: 'mock adapter: mirrors feeSchedules.ts, not a real Discogs figure' };
  }

  async importOrders(): Promise<MarketOrder[]> {
    return orders.orders.map((o) => ({
      orderId: o.id,
      statusLabel: o.status,
      countsAsSale: ['Payment Received', 'In Progress', 'Shipped'].includes(o.status),
      createdAt: new Date(o.created).toISOString(),
      items: o.items.map((it) => ({
        listingId: 'id' in it && it.id ? String(it.id) : null,
        itemId: String(it.release.id),
        price: it.price,
        title: it.release.description,
      })),
      shipping: o.shipping ? { value: o.shipping.value, currency: o.shipping.currency } : null,
    }));
  }

  async createListing(draft: ListingDraft, _opts: WriteOptions): Promise<WriteResult> {
    const problems = listingValueProblems(draft);
    const request = illustrative('/marketplace/listings', problems.length ? {} : createBody(draft));
    return { ok: problems.length === 0, dryRun: true, request, response: null, error: problems.join('; ') || null, listingId: null };
  }

  async updateListing(id: string, patch: ListingPatch, opts: UpdateOptions): Promise<WriteResult> {
    const refusal = editRefusal(opts.current.status, opts.current.statusLabel);
    const v = valuesOf(opts.current);
    const problems = refusal ? [refusal] : v ? listingValueProblems(applyPatch(v, patch)) : ['no media condition'];
    const request = illustrative(`/marketplace/listings/${id}`, problems.length ? {} : editBody(opts.current, patch));
    return { ok: problems.length === 0, dryRun: true, request, response: null, error: problems.join('; ') || null, listingId: id };
  }
}

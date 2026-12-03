/**
 * The marketplace adapter interface. Discogs is the first implementation;
 * eBay and StockX plug in here without touching the screens, the judgment
 * logic (src/lib/judge.ts) or the listings service.
 *
 * Deliberately absent: deleting listings, anything that writes to orders or
 * messages, and anything on a schedule. Adapters only write when the
 * listings service calls create/update for a proposal you approved.
 */

import type {
  ListingDraft, ListingStatus, ListingValues, MarketItem, MarketListing, MarketplaceId, MarketSignals, MoneyAmount, Release, WriteResult,
} from '../../src/types';

export interface Fee {
  readonly amount: number;
  readonly currency: string;
  /** What the figure covers, in the marketplace's words. */
  readonly covers: string;
}

/** A completed or pending order of yours, read-only. */
export interface MarketOrder {
  readonly orderId: string;
  readonly statusLabel: string;
  /** Paid for and not cancelled: counts as a sale. */
  readonly countsAsSale: boolean;
  readonly createdAt: string;
  readonly items: readonly { readonly listingId: string | null; readonly itemId: string; readonly price: MoneyAmount; readonly title: string }[];
  readonly shipping: MoneyAmount | null;
}

export type ListingPatch = Partial<Pick<ListingValues, 'price' | 'condition' | 'sleeveCondition' | 'comments' | 'allowOffers'>> & {
  readonly status?: Extract<ListingStatus, 'for-sale' | 'draft'>;
};

export interface WriteOptions {
  /** true = build and return the exact request, send nothing. */
  readonly dryRun: boolean;
}

export interface UpdateOptions extends WriteOptions {
  /** The listing as FlipScore last saw it. */
  readonly current: MarketListing;
  /** What the proposal assumed. A live write is refused if the marketplace no longer matches. */
  readonly expected: ListingValues;
}

export interface MarketplaceAdapter {
  readonly id: MarketplaceId;
  readonly label: string;
  /** The fee schedule component (feeSchedules.ts) that `feeFor` is cross-checked against. */
  readonly feeComponentKey: string;
  /** This marketplace's catalogue id for a release in your inventory, if known (Discogs: the release id). */
  itemIdFor(release: Release): string | null;
  /** null = ready to import; otherwise what's missing (e.g. no token). */
  readiness(): string | null;
  /** Every listing of yours, all statuses. */
  importListings(): Promise<MarketListing[]>;
  /** Pages read by the last importListings call. */
  readonly lastImportPages: number;
  getMarketSignals(item: MarketItem): Promise<MarketSignals>;
  /** The marketplace's own fee figure for a price, where it publishes one. */
  feeFor(price: number, currency: string): Promise<Fee>;
  createListing(draft: ListingDraft, opts: WriteOptions): Promise<WriteResult>;
  updateListing(id: string, patch: ListingPatch, opts: UpdateOptions): Promise<WriteResult>;
  /** Your orders, read-only: the "learn" step. */
  importOrders(): Promise<MarketOrder[]>;
}

/** Apply a patch to listing values (shared by adapters and the service). */
export function applyPatch(v: ListingValues, p: ListingPatch): ListingValues {
  return {
    ...v,
    ...(p.price !== undefined ? { price: p.price } : {}),
    ...(p.condition !== undefined ? { condition: p.condition } : {}),
    ...(p.sleeveCondition !== undefined ? { sleeveCondition: p.sleeveCondition } : {}),
    ...(p.comments !== undefined ? { comments: p.comments } : {}),
    ...(p.allowOffers !== undefined ? { allowOffers: p.allowOffers } : {}),
    ...(p.status !== undefined ? { status: p.status } : {}),
  };
}

/** The editable values of a listing. null when it has no condition (can't be written back). */
export function valuesOf(l: MarketListing): ListingValues | null {
  if (!l.condition) return null;
  return {
    price: l.price.value, currency: l.price.currency, condition: l.condition, sleeveCondition: l.sleeveCondition,
    comments: l.comments, allowOffers: l.allowOffers, status: l.status,
  };
}

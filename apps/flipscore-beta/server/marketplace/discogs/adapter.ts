/**
 * Discogs marketplace adapter. Everything Discogs-specific about listings
 * lives here: endpoint paths, response shapes, condition wording, status
 * wording, the edit rules. The rest of the app sees MarketListing,
 * MarketSignals and WriteResult.
 *
 * Endpoints (https://www.discogs.com/developers):
 *   GET  /users/{username}/inventory           your listings, paginated
 *   GET  /marketplace/listings/{id}            one listing (re-read before a live edit)
 *   GET  /marketplace/price_suggestions/{id}   estimate per condition; needs seller settings
 *   GET  /marketplace/stats/{id}               lowest price, number for sale
 *   GET  /releases/{id}                        community have / want
 *   GET  /marketplace/fee/{price}/{currency}   Discogs' selling fee for a price
 *   GET  /marketplace/orders                   your orders (read-only)
 *   POST /marketplace/listings                 create
 *   POST /marketplace/listings/{id}            edit
 */

import type {
  ListingDraft, ListingStatus, MarketItem, MarketListing, MarketSignals, MediaGrade, PriceEstimate, Release, SleeveGrade, WriteResult,
} from '../../../src/types';
import { editRefusal, listingValueProblems } from '../../../src/lib/grades';
import { HttpError } from '../../httpClient';
import { cleanArtist } from '../../discogs';
import { applyPatch, valuesOf, type Fee, type ListingPatch, type MarketOrder, type MarketplaceAdapter, type UpdateOptions, type WriteOptions } from '../adapter';
import type { DiscogsApi } from './api';

const DAY = 86_400_000;
/** Pagination guard: 100 pages × 100 = 10,000 listings. */
export const MAX_INVENTORY_PAGES = 100;
export const MAX_ORDER_PAGES = 5;

// --- Discogs wording ---------------------------------------------------------------

export const DISCOGS_MEDIA: Readonly<Record<MediaGrade, string>> = {
  M: 'Mint (M)',
  NM: 'Near Mint (NM or M-)',
  'VG+': 'Very Good Plus (VG+)',
  VG: 'Very Good (VG)',
  'G+': 'Good Plus (G+)',
  G: 'Good (G)',
  F: 'Fair (F)',
  P: 'Poor (P)',
};
export const DISCOGS_SLEEVE: Readonly<Record<SleeveGrade, string>> = {
  ...DISCOGS_MEDIA,
  generic: 'Generic',
  'not-graded': 'Not Graded',
  'no-cover': 'No Cover',
};
const MEDIA_FROM = new Map(Object.entries(DISCOGS_MEDIA).map(([k, v]) => [v, k as MediaGrade]));
const SLEEVE_FROM = new Map(Object.entries(DISCOGS_SLEEVE).map(([k, v]) => [v, k as SleeveGrade]));

export const mediaFromDiscogs = (s: string | null | undefined): MediaGrade | null => (s ? MEDIA_FROM.get(s) ?? null : null);
export const sleeveFromDiscogs = (s: string | null | undefined): SleeveGrade | null => (s ? SLEEVE_FROM.get(s) ?? null : null);

const STATUS_FROM: Record<string, ListingStatus> = {
  'For Sale': 'for-sale', Draft: 'draft', Expired: 'expired', Sold: 'sold', Suspended: 'suspended', Deleted: 'removed',
};
const STATUS_TO: Partial<Record<ListingStatus, string>> = { 'for-sale': 'For Sale', draft: 'Draft' };

/** Order statuses that mean the buyer paid and it wasn't cancelled. */
const SALE_STATUSES = new Set(['Payment Received', 'In Progress', 'Shipped']);

// --- Raw shapes (only the fields we read) -------------------------------------------------

interface RawPrice { value: number; currency: string }
export interface RawListing {
  id: number;
  status: string;
  price: RawPrice;
  allow_offers?: boolean;
  condition?: string;
  sleeve_condition?: string;
  posted?: string;
  comments?: string;
  uri?: string;
  release: {
    id: number;
    description?: string;
    artist?: string;
    title?: string;
    format?: string;
    year?: number;
    catalog_number?: string;
    thumbnail?: string;
  };
  // Owner-only
  location?: string;
  external_id?: string;
  weight?: number;
  format_quantity?: number | 'auto';
  quantity?: number;
}
interface RawInventory {
  pagination: { page: number; pages: number; per_page: number; items: number };
  listings: RawListing[];
}
type RawSuggestions = Record<string, RawPrice>;
interface RawStats { lowest_price: RawPrice | null; num_for_sale: number | null; blocked_from_sale?: boolean }
interface RawRelease { id: number; community?: { have?: number; want?: number } }
interface RawOrders {
  pagination: { page: number; pages: number };
  orders: {
    id: string;
    status: string;
    created: string;
    items: { id?: number; release: { id: number; description?: string }; price: RawPrice }[];
    shipping?: RawPrice | null;
  }[];
}

// --- Mapping -------------------------------------------------------------------------------

export function toMarketListing(r: RawListing): MarketListing {
  const rel = r.release;
  const fromDesc = rel.description ? /^(.*?) - (.*?)(?: \((.*)\))?$/.exec(rel.description) : null;
  const item: MarketItem = {
    marketplace: 'discogs',
    itemId: String(rel.id),
    artist: cleanArtist(rel.artist ?? fromDesc?.[1] ?? ''),
    title: rel.title ?? fromDesc?.[2] ?? rel.description ?? `Release ${rel.id}`,
    format: rel.format ?? fromDesc?.[3] ?? '',
    year: rel.year || null,
    catalogNumber: rel.catalog_number || null,
    thumb: rel.thumbnail || null,
    url: `https://www.discogs.com/release/${rel.id}`,
  };
  return {
    marketplace: 'discogs',
    listingId: String(r.id),
    status: STATUS_FROM[r.status] ?? 'other',
    statusLabel: r.status,
    price: { value: r.price.value, currency: r.price.currency },
    condition: mediaFromDiscogs(r.condition),
    sleeveCondition: sleeveFromDiscogs(r.sleeve_condition),
    postedAt: r.posted ? new Date(r.posted).toISOString() : null,
    comments: r.comments ?? '',
    allowOffers: r.allow_offers ?? false,
    item,
    url: r.uri ?? `https://www.discogs.com/sell/item/${r.id}`,
    owner: {
      location: r.location || null,
      externalId: r.external_id || null,
      weight: typeof r.weight === 'number' ? r.weight : null,
      formatQuantity: typeof r.format_quantity === 'number' ? r.format_quantity : null,
      quantity: typeof r.quantity === 'number' ? r.quantity : null,
    },
  };
}

export function toEstimates(raw: RawSuggestions): PriceEstimate[] {
  const out: PriceEstimate[] = [];
  for (const [label, p] of Object.entries(raw)) {
    const grade = mediaFromDiscogs(label);
    if (grade && p && typeof p.value === 'number' && p.value > 0) {
      out.push({ grade, price: Math.round(p.value * 100) / 100, currency: p.currency });
    }
  }
  return out;
}

export const SELLER_SETTINGS_NOTE =
  'Discogs only gives price suggestions once your seller settings are filled in (discogs.com/settings/seller). Fill them in, then re-import.';

/** The body of an edit: Discogs needs release_id, condition and price on every edit, so send the full listing with the change applied. */
export function editBody(l: MarketListing, patch: ListingPatch): Record<string, unknown> {
  const v = valuesOf(l);
  if (!v) throw new Error('listing has no media condition');
  const next = applyPatch(v, patch);
  const body: Record<string, unknown> = {
    release_id: Number(l.item.itemId),
    condition: DISCOGS_MEDIA[next.condition],
    price: next.price,
    comments: next.comments,
    allow_offers: next.allowOffers,
  };
  if (next.sleeveCondition) body.sleeve_condition = DISCOGS_SLEEVE[next.sleeveCondition];
  // Discogs takes "For Sale" or "Draft" here. An Expired listing is edited without a status.
  const status = STATUS_TO[next.status];
  if (status) body.status = status;
  if (l.owner.externalId) body.external_id = l.owner.externalId;
  if (l.owner.location) body.location = l.owner.location;
  if (l.owner.weight !== null) body.weight = l.owner.weight;
  if (l.owner.formatQuantity !== null) body.format_quantity = l.owner.formatQuantity;
  return body;
}

export function createBody(d: ListingDraft): Record<string, unknown> {
  const body: Record<string, unknown> = {
    release_id: Number(d.itemId),
    condition: DISCOGS_MEDIA[d.condition],
    price: d.price,
    comments: d.comments,
    allow_offers: d.allowOffers,
    status: d.status === 'for-sale' ? 'For Sale' : 'Draft',
    external_id: d.lotId,
  };
  if (d.sleeveCondition) body.sleeve_condition = DISCOGS_SLEEVE[d.sleeveCondition];
  return body;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// --- The adapter ---------------------------------------------------------------------------

export class DiscogsAdapter implements MarketplaceAdapter {
  readonly id = 'discogs' as const;
  readonly label = 'Discogs';
  readonly feeComponentKey = 'discogs-selling-fee';
  lastImportPages = 0;

  itemIdFor(release: Release): string | null {
    return release.discogsReleaseId ? String(release.discogsReleaseId) : null;
  }

  constructor(
    private readonly api: DiscogsApi,
    private readonly username: string | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  readiness(): string | null {
    if (!this.api.authenticated) return 'Add DISCOGS_TOKEN (a personal access token) to .env and restart.';
    if (!this.username) return 'Add DISCOGS_USERNAME to .env and restart, so FlipScore knows whose inventory to read.';
    return null;
  }

  async importListings(): Promise<MarketListing[]> {
    if (!this.username) throw new Error('DISCOGS_USERNAME is not set.');
    const out: MarketListing[] = [];
    const user = encodeURIComponent(this.username);
    let pages = 1;
    let page = 1;
    for (; page <= Math.min(pages, MAX_INVENTORY_PAGES); page++) {
      const r = await this.api.get<RawInventory>(`/users/${user}/inventory?per_page=100&page=${page}&sort=listed&sort_order=desc`);
      pages = Math.max(1, r.pagination?.pages ?? 1);
      out.push(...(r.listings ?? []).map(toMarketListing));
    }
    this.lastImportPages = page - 1;
    return out;
  }

  async getMarketSignals(item: MarketItem): Promise<MarketSignals> {
    const id = Number(item.itemId);
    if (!Number.isInteger(id) || id <= 0) throw new Error(`not a Discogs release id: ${item.itemId}`);

    let estimates: PriceEstimate[] | null = null;
    let estimatesUnavailable: string | null = null;
    try {
      estimates = toEstimates(await this.api.get<RawSuggestions>(`/marketplace/price_suggestions/${id}`, DAY));
    } catch (e) {
      if (e instanceof HttpError && /seller settings/i.test(e.body)) estimatesUnavailable = SELLER_SETTINGS_NOTE;
      else if (e instanceof HttpError && e.status === 404) estimates = [];
      else estimatesUnavailable = `Discogs price suggestions failed (${errText(e)}).`;
    }
    const stats = await this.api.get<RawStats>(`/marketplace/stats/${id}?curr_abbr=USD`, DAY);
    const release = await this.api.get<RawRelease>(`/releases/${id}?curr_abbr=USD`, DAY);
    return {
      marketplace: 'discogs',
      itemId: item.itemId,
      fetchedAt: this.now().toISOString(),
      estimates,
      estimatesUnavailable,
      // Discogs doesn't say what condition the lowest copy is in.
      lowestListed: stats.lowest_price && stats.lowest_price.value > 0
        ? { price: stats.lowest_price.value, currency: stats.lowest_price.currency, condition: null }
        : null,
      numForSale: stats.num_for_sale ?? (stats.lowest_price === null ? 0 : null),
      blockedFromSale: stats.blocked_from_sale === true,
      have: release.community?.have ?? null,
      want: release.community?.want ?? null,
    };
  }

  async feeFor(price: number, currency: string): Promise<Fee> {
    const r = await this.api.get<RawPrice>(`/marketplace/fee/${price.toFixed(2)}/${currency}`, DAY);
    return { amount: r.value, currency: r.currency, covers: 'Discogs selling fee on the item price (excludes payment processing and shipping)' };
  }

  async importOrders(): Promise<MarketOrder[]> {
    const out: MarketOrder[] = [];
    let pages = 1;
    for (let page = 1; page <= Math.min(pages, MAX_ORDER_PAGES); page++) {
      const r = await this.api.get<RawOrders>(`/marketplace/orders?per_page=100&page=${page}&sort=created&sort_order=desc`);
      pages = Math.max(1, r.pagination?.pages ?? 1);
      for (const o of r.orders ?? []) {
        out.push({
          orderId: o.id,
          statusLabel: o.status,
          countsAsSale: SALE_STATUSES.has(o.status),
          createdAt: new Date(o.created).toISOString(),
          items: (o.items ?? []).map((it) => ({
            listingId: it.id ? String(it.id) : null,
            itemId: String(it.release.id),
            price: { value: it.price.value, currency: it.price.currency },
            title: it.release.description ?? `Release ${it.release.id}`,
          })),
          shipping: o.shipping ? { value: o.shipping.value, currency: o.shipping.currency } : null,
        });
      }
    }
    return out;
  }

  async createListing(draft: ListingDraft, opts: WriteOptions): Promise<WriteResult> {
    const problems = listingValueProblems({ ...draft, status: draft.status });
    if (!/^\d+$/.test(draft.itemId)) problems.push('the lot must be linked to its exact Discogs release first');
    const body = problems.length ? null : createBody(draft);
    const request = this.api.describe('/marketplace/listings', body ?? {});
    if (problems.length) return { ok: false, dryRun: opts.dryRun, request, response: null, error: problems.join('; '), listingId: null };
    if (opts.dryRun) return { ok: true, dryRun: true, request, response: null, error: null, listingId: null };
    try {
      const res = await this.api.post('/marketplace/listings', body);
      const ok = res.status === 201 || res.status === 200;
      const id = ok && res.body && typeof res.body === 'object' ? (res.body as { listing_id?: number }).listing_id : undefined;
      return {
        ok, dryRun: false, request, response: res, listingId: id ? String(id) : null,
        error: ok ? null : `Discogs answered HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`,
      };
    } catch (e) {
      return { ok: false, dryRun: false, request, response: null, error: errText(e), listingId: null };
    }
  }

  async updateListing(id: string, patch: ListingPatch, opts: UpdateOptions): Promise<WriteResult> {
    const path = `/marketplace/listings/${encodeURIComponent(id)}`;
    const fail = (request: WriteResult['request'], error: string, response: WriteResult['response'] = null): WriteResult =>
      ({ ok: false, dryRun: opts.dryRun, request, response, error, listingId: id });

    const plan = (l: MarketListing) => {
      const refusal = editRefusal(l.status, l.statusLabel);
      const v = valuesOf(l);
      const problems = refusal ? [refusal] : v ? listingValueProblems(applyPatch(v, patch)) : ['the listing has no media condition'];
      const body = problems.length ? {} : editBody(l, patch);
      return { problems, request: this.api.describe(path, body), body };
    };

    // Dry run: from what FlipScore last saw. No request at all.
    if (opts.dryRun) {
      const p = plan(opts.current);
      return p.problems.length ? fail(p.request, p.problems.join('; ')) : { ok: true, dryRun: true, request: p.request, response: null, error: null, listingId: id };
    }

    // Live: re-read the listing so the edit is built on Discogs' current values, not a stale copy.
    let fresh: MarketListing;
    try {
      fresh = toMarketListing(await this.api.get<RawListing>(path));
    } catch (e) {
      return fail(this.api.describe(path, {}), `Couldn't re-read the listing before editing it: ${errText(e)}`);
    }
    const p = plan(fresh);
    if (p.problems.length) return fail(p.request, p.problems.join('; '));
    const changed: string[] = [];
    if (fresh.price.value !== opts.expected.price) changed.push(`price is now ${fresh.price.value} ${fresh.price.currency}`);
    if (fresh.condition !== opts.expected.condition) changed.push(`condition is now ${fresh.condition ?? 'unset'}`);
    if (fresh.status !== opts.expected.status) changed.push(`status is now ${fresh.statusLabel}`);
    if (changed.length) {
      return fail(p.request, `The listing changed on Discogs since this was proposed (${changed.join(', ')}). Nothing was sent. Re-import and suggest again.`);
    }
    try {
      const res = await this.api.post(path, p.body);
      const ok = res.status === 204 || res.status === 200;
      return ok
        ? { ok: true, dryRun: false, request: p.request, response: res, error: null, listingId: id }
        : fail(p.request, `Discogs answered HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`, res);
    } catch (e) {
      return fail(p.request, errText(e));
    }
  }
}


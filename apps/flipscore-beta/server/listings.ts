/**
 * Listing assistance, marketplace-agnostic: import → reconcile → judge →
 * propose → review → approve. Talks to a marketplace only through a
 * MarketplaceAdapter, and judges only through src/lib/judge.ts.
 *
 * Nothing here runs on a timer. Judgments are made after an import you start;
 * proposals are made only when you click Suggest; writes happen only when you
 * approve a proposal, and only for real when MARKETPLACE_WRITES_ENABLED=true.
 */

import type { ListingCostInput } from '../src/data/inputs';
import { roundCents } from '../src/lib/economics';
import { feeLines } from '../src/lib/economics';
import { FEE_SCHEDULES, type FeeSchedule } from '../src/lib/feeSchedules';
import { editRefusal, listingValueProblems } from '../src/lib/grades';
import { followedAdvice, judgeListing, netAt, verdictAt, withinRange, type JudgmentBody, type OwnSaleSignal } from '../src/lib/judge';
import { remainingQuantity } from '../src/lib/lots';
import type {
  ApproveResult, FeeCheck, ImportReport, InventoryLot, ListingChange, ListingDetail, ListingDraft, ListingJudgment, ListingProposal,
  ListingRow, ListingStatus, ListingValues, MarketListing, MarketplaceStatus, MarketplaceWrite, MarketSignals, OwnSale, Platform,
  WriteMode, WriteResult,
} from '../src/types';
import type { ServerConfig } from './config';
import { listingKey, type Store, type StoredListing } from './store';
import { Conflict, NotFound } from './errors';
import { applyPatch, valuesOf, type ListingPatch, type MarketOrder, type MarketplaceAdapter } from './marketplace/adapter';
import { ValidationError } from './validate';

const DAY = 86_400_000;
/** Listings that get judged: live ones, and ones you could relist or publish. Sold ones don't. */
const JUDGED: ReadonlySet<ListingStatus> = new Set(['for-sale', 'draft', 'expired']);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const PLATFORMS: readonly string[] = ['discogs', 'ebay'] satisfies readonly Platform[];

export interface ListingsDeps {
  store: Store;
  adapter: MarketplaceAdapter;
  config: Pick<ServerConfig, 'marketplaceWritesEnabled' | 'listingStaleDays'>;
  /** Record a sale against a lot (goes through FlipService so drop predictions get their outcome). */
  recordLotSale: (lotId: string, sale: { quantity: number; unitPrice: number; shippingChargedPerUnit: number; platform: Platform; date: string }) => void;
  /** Create a lot (for "Needs cost"). */
  addLot: (lot: Omit<InventoryLot, 'id' | 'sales'>) => InventoryLot;
  /** Shown in the status line. */
  username?: string | null;
  now?: () => Date;
  log?: (msg: string) => void;
  /** 'demo' only for the server-side mock adapter. */
  writeModeOverride?: WriteMode;
}

/**
 * Which lot a listing draws on. Release id first; external_id breaks ties
 * between lots of the same release, and matches lots with no release id.
 * A lot can't cover more listings than it has copies.
 */
export function matchListing(
  l: MarketListing,
  lots: readonly InventoryLot[],
  used: ReadonlyMap<string, number>,
  itemIdFor: (lot: InventoryLot) => string | null,
): { lotId: string; reason: string } | null {
  const room = (lot: InventoryLot) => lot.quantity - (used.get(lot.id) ?? 0);
  const ext = l.owner.externalId;
  const byItem = lots.filter((x) => itemIdFor(x) === l.item.itemId && room(x) > 0);
  if (byItem.length) {
    const viaExt = ext ? byItem.find((x) => x.id === ext) : undefined;
    if (viaExt) return { lotId: viaExt.id, reason: 'release id + external id' };
    if (byItem.length === 1) return { lotId: byItem[0]!.id, reason: 'release id' };
    const oldest = [...byItem].sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate) || a.id.localeCompare(b.id))[0]!;
    return { lotId: oldest.id, reason: `release id (oldest of ${byItem.length} lots with copies not yet listed)` };
  }
  if (ext) {
    const e = lots.find((x) => x.id === ext && room(x) > 0);
    if (e) return { lotId: e.id, reason: 'external id' };
  }
  return null;
}

const sameJudgment = (a: ListingJudgment, b: JudgmentBody) =>
  a.verdict === b.verdict && a.price.value === b.price.value && a.price.currency === b.price.currency &&
  a.recommendedLow === b.recommendedLow && a.recommendedHigh === b.recommendedHigh &&
  a.recommendedPrice === b.recommendedPrice && a.confidence === b.confidence && a.costBasis === b.costBasis &&
  a.condition === b.condition && a.listingStatus === b.listingStatus;

const describePrice = (l: MarketListing) => `${l.price.value.toFixed(2)} ${l.price.currency}`;
const titleOf = (l: MarketListing) => `${l.item.artist} — ${l.item.title}`;

/** The fields a proposal changes, as a patch. */
function patchBetween(before: ListingValues, after: ListingValues): ListingPatch {
  const p: { -readonly [K in keyof ListingPatch]: ListingPatch[K] } = {};
  if (after.price !== before.price) p.price = after.price;
  if (after.condition !== before.condition) p.condition = after.condition;
  if (after.sleeveCondition !== before.sleeveCondition) p.sleeveCondition = after.sleeveCondition;
  if (after.comments !== before.comments) p.comments = after.comments;
  if (after.allowOffers !== before.allowOffers) p.allowOffers = after.allowOffers;
  if (after.status !== before.status && (after.status === 'for-sale' || after.status === 'draft')) p.status = after.status;
  return p;
}

export class ListingsService {
  private readonly now: () => Date;
  private importing = false;
  private judging: { done: number; total: number } | null = null;
  private judgeChain: Promise<void> = Promise.resolve();
  /** Why a listing has no current judgment (transient; not logged). */
  private readonly notes = new Map<string, string>();

  constructor(private readonly d: ListingsDeps) {
    this.now = d.now ?? (() => new Date());
  }

  private get mp() {
    return this.d.adapter.id;
  }
  private get schedule(): FeeSchedule {
    const s = (FEE_SCHEDULES as Record<string, FeeSchedule | undefined>)[this.mp];
    if (!s) throw new Error(`no fee schedule for ${this.mp}`);
    return s;
  }
  get writeMode(): WriteMode {
    return this.d.writeModeOverride ?? (this.d.config.marketplaceWritesEnabled ? 'live' : 'dry-run');
  }
  private itemIdForLot = (lot: InventoryLot) => this.d.adapter.itemIdFor(lot.release);

  /** Resolves when background judging has finished (tests, and the import button). */
  idle(): Promise<void> {
    return this.judgeChain;
  }

  // --- status -----------------------------------------------------------------------

  status(): MarketplaceStatus {
    const ready = this.d.adapter.readiness();
    return {
      marketplace: this.mp,
      label: this.d.adapter.label,
      configured: ready === null,
      note: ready ?? `Ready. Writes are ${this.writeMode === 'live' ? 'LIVE: approved changes are sent' : this.writeMode === 'demo' ? 'simulated (mock adapter)' : 'dry runs only (MARKETPLACE_WRITES_ENABLED=false)'}.`,
      username: this.d.username ?? null,
      writeMode: this.writeMode,
      staleAfterDays: this.d.config.listingStaleDays,
      lastImport: this.d.store.latestImport(this.mp),
      importing: this.importing,
      judging: this.judging,
      pendingProposals: this.d.store.listProposals().filter((p) => p.status === 'pending').length,
    };
  }

  // --- import + reconcile -------------------------------------------------------------

  async importNow(): Promise<ImportReport> {
    const ready = this.d.adapter.readiness();
    if (ready) throw new ValidationError(ready);
    if (this.importing) throw new Conflict('An import is already running.');
    this.importing = true;
    try {
      const fetched = await this.d.adapter.importListings();
      const pages = this.d.adapter.lastImportPages;
      let orders: MarketOrder[] = [];
      const orderNotes: string[] = [];
      try {
        orders = await this.d.adapter.importOrders();
      } catch (e) {
        orderNotes.push(`Orders couldn't be read: ${errMsg(e)}`);
      }
      const report = this.d.store.transaction(() => this.applyImport(fetched, pages, orders, orderNotes));
      this.d.log?.(`[listings] imported ${report.listings} ${this.d.adapter.label} listings: ${report.changes.length} changes, ${report.needsCost} need cost, ${report.orders.newSales} new sales.`);
      this.queueJudging(null);
      return report;
    } finally {
      this.importing = false;
    }
  }

  private applyImport(fetched: readonly MarketListing[], pages: number, orders: readonly MarketOrder[], orderNotes: string[]): ImportReport {
    const { store } = this.d;
    const at = this.now().toISOString();
    const existing = new Map(store.listMarketListings(this.mp).map((s) => [s.key, s]));
    const seen = new Set<string>();
    const changes: ListingChange[] = [];
    const byStatus: Partial<Record<ListingStatus, number>> = {};

    for (const l of fetched) {
      const key = listingKey(this.mp, l.listingId);
      if (seen.has(key)) continue;
      seen.add(key);
      byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
      const prev = existing.get(key);
      if (!prev) {
        changes.push({ kind: 'new', key, title: titleOf(l), before: null, after: `${l.statusLabel} · ${describePrice(l)}` });
        store.saveMarketListing({ key, listing: l, lotId: null, matchReason: null, firstSeen: at, lastSeen: at, priceChangedAt: null });
        continue;
      }
      const priceChanged = prev.listing.price.value !== l.price.value || prev.listing.price.currency !== l.price.currency;
      const statusChanged = prev.listing.status !== l.status;
      if (priceChanged) {
        changes.push({ kind: 'price-changed', key, title: titleOf(l), before: describePrice(prev.listing), after: describePrice(l) });
        this.recordOutcome(key, 'repriced', l.price.value, 'import');
      }
      if (statusChanged) {
        const kind = l.status === 'sold' ? 'now-sold' : l.status === 'expired' ? 'now-expired' : 'status-changed';
        changes.push({ kind, key, title: titleOf(l), before: prev.listing.statusLabel, after: l.statusLabel });
        if (l.status === 'sold') this.recordOutcome(key, 'sold', l.price.value, 'import');
        if (l.status === 'expired') this.recordOutcome(key, 'expired', null, 'import');
      }
      store.saveMarketListing({ ...prev, listing: l, lastSeen: at, priceChangedAt: priceChanged ? at : prev.priceChangedAt });
    }
    for (const prev of existing.values()) {
      if (seen.has(prev.key) || prev.listing.status === 'removed') continue;
      changes.push({ kind: 'gone', key: prev.key, title: titleOf(prev.listing), before: prev.listing.statusLabel, after: 'not returned' });
      store.saveMarketListing({ ...prev, listing: { ...prev.listing, status: 'removed', statusLabel: `Not returned by ${this.d.adapter.label}` } });
    }

    // Reconcile: link unmatched listings to lots. Existing links stay put.
    const lots = store.listLots();
    const all = store.listMarketListings(this.mp).filter((s) => s.listing.status !== 'removed');
    const used = new Map<string, number>();
    for (const s of all) if (s.lotId) used.set(s.lotId, (used.get(s.lotId) ?? 0) + 1);
    // Oldest listings claim copies first.
    for (const s of [...all].sort((a, b) => (a.listing.postedAt ?? a.firstSeen).localeCompare(b.listing.postedAt ?? b.firstSeen) || a.key.localeCompare(b.key))) {
      if (s.lotId) continue;
      const m = matchListing(s.listing, lots, used, this.itemIdForLot);
      if (!m) continue;
      used.set(m.lotId, (used.get(m.lotId) ?? 0) + 1);
      store.saveMarketListing({ ...s, lotId: m.lotId, matchReason: m.reason });
    }
    const after = store.listMarketListings(this.mp).filter((s) => s.listing.status !== 'removed');

    const report: ImportReport = {
      id: store.newId('imp'),
      marketplace: this.mp,
      at,
      listings: seen.size,
      pages,
      byStatus,
      changes,
      matched: after.filter((s) => s.lotId).length,
      needsCost: after.filter((s) => !s.lotId && s.listing.status !== 'sold').length,
      orders: this.applyOrders(orders, orderNotes),
    };
    store.insertImport(report);
    return report;
  }

  /** Paid orders become your own sales (and lot sales, which resolve drop predictions). Idempotent. */
  private applyOrders(orders: readonly MarketOrder[], notes: string[]): ImportReport['orders'] {
    const { store } = this.d;
    let seen = 0;
    let newSales = 0;
    let recordedToLots = 0;
    let unmatched = 0;
    const platform = PLATFORMS.includes(this.mp) ? (this.mp as Platform) : null;
    for (const o of orders) {
      if (!o.countsAsSale) continue;
      seen++;
      const ship = o.shipping && o.items.length ? roundCents(o.shipping.value / o.items.length) : 0;
      for (const it of o.items) {
        const key = `${this.mp}:${o.orderId}:${it.listingId ?? `r${it.itemId}`}`;
        if (store.hasOwnSale(key)) continue;
        newSales++;
        const stored = it.listingId ? store.getMarketListing(listingKey(this.mp, it.listingId)) : null;
        let lot = stored?.lotId ? store.getLot(stored.lotId) : null;
        if (!lot) {
          lot = store.listLots()
            .filter((x) => this.itemIdForLot(x) === it.itemId && remainingQuantity(x) > 0)
            .sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate))[0] ?? null;
        }
        let note: string | null = null;
        let lotId: string | null = null;
        if (!platform) note = 'No inventory platform for this marketplace yet.';
        else if (it.price.currency !== 'USD') note = `Sold in ${it.price.currency}; inventory is in USD, so it wasn't recorded against a lot.`;
        else if (!lot) note = 'No inventory lot for this release.';
        else if (remainingQuantity(lot) <= 0) note = 'Its lot has no copies left to sell.';
        else {
          this.d.recordLotSale(lot.id, { quantity: 1, unitPrice: it.price.value, shippingChargedPerUnit: ship, platform, date: o.createdAt });
          lotId = lot.id;
          recordedToLots++;
        }
        if (!lotId) unmatched++;
        const sale: OwnSale = {
          key, marketplace: this.mp, itemId: it.itemId, listingId: it.listingId, orderId: o.orderId, soldAt: o.createdAt,
          price: it.price, shippingPerItem: ship, condition: stored?.listing.condition ?? null, title: it.title, lotId, note,
        };
        store.insertOwnSale(sale);
      }
    }
    return { seen, newSales, recordedToLots, unmatched, notes };
  }

  /** Append an outcome to the listing's latest judgment, if it doesn't have one yet. */
  private recordOutcome(key: string, kind: 'sold' | 'repriced' | 'expired', price: number | null, via: 'import' | 'flipscore'): void {
    const j = this.d.store.latestJudgment(key);
    if (!j || j.outcome) return;
    const now = this.now();
    this.d.store.appendJudgmentOutcome(j.id, {
      recordedAt: now.toISOString(), kind, price, via,
      withinRange: price === null ? null : withinRange(price, j),
      followedAdvice: kind === 'repriced' && price !== null ? followedAdvice(price, j) : null,
      daysAfterJudgment: Math.max(0, Math.floor((now.getTime() - Date.parse(j.judgedAt)) / DAY)),
    });
  }

  // --- judging ----------------------------------------------------------------------------

  private queueJudging(keys: readonly string[] | null): void {
    this.judgeChain = this.judgeChain.then(() => this.judgeAll(keys)).catch((e: unknown) => {
      this.judging = null;
      this.d.log?.(`[listings] judging failed: ${errMsg(e)}`);
    });
  }

  private ownSalesFor(itemId: string, currency: string): OwnSaleSignal[] {
    return this.d.store.listOwnSales({ marketplace: this.mp, itemId })
      .filter((s) => s.price.currency === currency)
      .map((s) => ({ price: s.price.value, soldAt: s.soldAt, condition: s.condition }));
  }

  private judgeBody(sl: StoredListing, signals: MarketSignals | null): JudgmentBody {
    const lot = sl.lotId ? this.d.store.getLot(sl.lotId) : null;
    return judgeListing({
      listing: sl.listing,
      signals,
      costBasis: lot?.unitCost ?? null,
      ownSales: this.ownSalesFor(sl.listing.item.itemId, sl.listing.price.currency),
      feeSchedule: this.schedule,
      now: this.now(),
      staleAfterDays: this.d.config.listingStaleDays,
      priceChangedAt: sl.priceChangedAt,
    });
  }

  /** Judge every For Sale, Draft and Expired listing (or just `keys`). Logs a judgment only when something changed. */
  private async judgeAll(keys: readonly string[] | null): Promise<void> {
    const targets = this.d.store.listMarketListings(this.mp)
      .filter((s) => JUDGED.has(s.listing.status) && (!keys || keys.includes(s.key)));
    const groups = new Map<string, StoredListing[]>();
    for (const s of targets) groups.set(s.listing.item.itemId, [...(groups.get(s.listing.item.itemId) ?? []), s]);
    this.judging = { done: 0, total: targets.length };
    for (const group of groups.values()) {
      let signals: MarketSignals;
      try {
        signals = await this.d.adapter.getMarketSignals(group[0]!.listing.item);
      } catch (e) {
        for (const s of group) this.notes.set(s.key, `Market data unavailable: ${errMsg(e)}`);
        this.judging = { done: this.judging.done + group.length, total: this.judging.total };
        continue;
      }
      for (const s of group) {
        // Re-read: an approved write or a new import may have changed it meanwhile.
        const cur = this.d.store.getMarketListing(s.key);
        if (cur && JUDGED.has(cur.listing.status)) this.logJudgment(cur, this.judgeBody(cur, signals));
      }
      this.judging = { done: this.judging.done + group.length, total: this.judging.total };
    }
    this.judging = null;
  }

  private logJudgment(sl: StoredListing, body: JudgmentBody): void {
    this.notes.delete(sl.key);
    const latest = this.d.store.latestJudgment(sl.key);
    if (latest && !latest.outcome && sameJudgment(latest, body)) return;
    this.d.store.insertJudgment({ id: this.d.store.newId('jdg'), listingKey: sl.key, ...body });
  }

  // --- reading ------------------------------------------------------------------------------

  private row(sl: StoredListing, pending: ReadonlyMap<string, string>): ListingRow {
    const lot = sl.lotId ? this.d.store.getLot(sl.lotId) : null;
    let judgment = this.d.store.latestJudgment(sl.key);
    let note = this.notes.get(sl.key) ?? null;
    if (judgment && JUDGED.has(sl.listing.status) && (judgment.listingStatus !== sl.listing.status || judgment.price.value !== sl.listing.price.value || judgment.costBasis !== (lot?.unitCost ?? null))) {
      judgment = null;
      note ??= 'Changed since the last judgment; re-import to judge it again.';
    }
    if (!judgment && !note && JUDGED.has(sl.listing.status)) note = this.judging ? 'Judging…' : 'Not judged yet. Import to judge it.';
    return {
      key: sl.key,
      listing: sl.listing,
      lotId: lot ? lot.id : null,
      matchReason: lot ? sl.matchReason : null,
      costBasis: lot?.unitCost ?? null,
      firstSeenAt: sl.firstSeen,
      priceChangedAt: sl.priceChangedAt,
      judgment,
      judgmentNote: note,
      pendingProposalId: pending.get(sl.key) ?? null,
    };
  }

  private pendingByKey(): Map<string, string> {
    return new Map(this.d.store.listProposals().filter((p) => p.status === 'pending' && p.listingKey).map((p) => [p.listingKey!, p.id]));
  }

  rows(): ListingRow[] {
    const pending = this.pendingByKey();
    return this.d.store.listMarketListings(this.mp).filter((s) => s.listing.status !== 'removed').map((s) => this.row(s, pending));
  }

  private stored(key: string): StoredListing {
    const sl = this.d.store.getMarketListing(key);
    if (!sl) throw new NotFound(`listing ${key}`);
    return sl;
  }

  async detail(key: string): Promise<ListingDetail> {
    const sl = this.stored(key);
    const row = this.row(sl, this.pendingByKey());
    const prices = [...new Set([sl.listing.price.value, row.judgment?.recommendedPrice].filter((p): p is number => typeof p === 'number'))];
    const feeChecks: FeeCheck[] = [];
    for (const price of prices) feeChecks.push(await this.feeCheck(price, sl.listing.price.currency));
    return {
      row,
      history: this.d.store.listJudgments({ key }),
      ownSales: this.d.store.listOwnSales({ marketplace: this.mp, itemId: sl.listing.item.itemId }),
      feeChecks,
    };
  }

  private async feeCheck(price: number, currency: string): Promise<FeeCheck> {
    const line = feeLines({ salePrice: price, platform: this.schedule.platform, feeSchedule: this.schedule }).find((l) => l.key === this.d.adapter.feeComponentKey);
    const scheduleFee = line?.amount ?? 0;
    try {
      const fee = await this.d.adapter.feeFor(price, currency);
      if (fee.currency !== currency) {
        return { price, currency, marketplaceFee: fee.amount, scheduleFee, agrees: null, note: `${this.d.adapter.label} answered in ${fee.currency}; not compared.` };
      }
      const agrees = Math.abs(fee.amount - scheduleFee) <= 0.011;
      return {
        price, currency, marketplaceFee: fee.amount, scheduleFee, agrees,
        note: agrees
          ? `${this.d.adapter.label}'s fee endpoint agrees with feeSchedules.ts (${fee.covers}).`
          : `${this.d.adapter.label} says ${fee.amount.toFixed(2)}, feeSchedules.ts says ${scheduleFee.toFixed(2)} (${fee.covers}). Update the schedule if Discogs is right.`,
      };
    } catch (e) {
      return { price, currency, marketplaceFee: null, scheduleFee, agrees: null, note: `Couldn't ask ${this.d.adapter.label} for its fee: ${errMsg(e)}` };
    }
  }

  proposals(): ListingProposal[] {
    return this.d.store.listProposals();
  }
  writes(): MarketplaceWrite[] {
    return this.d.store.listWrites();
  }
  judgments(): ListingJudgment[] {
    return this.d.store.listJudgments();
  }

  // --- needs cost -------------------------------------------------------------------------

  /** Enter cost basis for unmatched listings: one lot for all of them. Never invents a cost. */
  setCost(input: ListingCostInput): ListingRow[] {
    const { store } = this.d;
    const rows = input.keys.map((k) => this.stored(k));
    if (!rows.length) throw new ValidationError('choose at least one listing');
    if (rows.some((r) => r.lotId)) throw new ValidationError('some of these listings already have a cost basis (they match a lot)');
    const first = rows[0]!.listing;
    if (rows.some((r) => r.listing.item.itemId !== first.item.itemId)) throw new ValidationError('one cost entry covers copies of one release; enter the others separately');
    const qty = rows.length;
    const unitCost = roundCents(input.unitCost + input.inboundShipping / qty);
    const platform = PLATFORMS.includes(this.mp) ? (this.mp as Platform) : 'discogs';
    const item = first.item;
    const lot = this.d.addLot({
      release: {
        artist: item.artist, title: item.title, label: '', variant: item.format, pressingSize: null,
        releaseDate: `${item.year ?? 1970}-01-01`,
        discogsReleaseId: this.mp === 'discogs' && /^\d+$/.test(item.itemId) ? Number(item.itemId) : null,
        discogsMasterId: null,
      },
      quantity: qty,
      unitCost,
      purchaseDate: input.purchaseDate,
      platform,
      listedPrice: first.status === 'for-sale' ? first.price.value : null,
      dropId: null,
    });
    store.transaction(() => {
      for (const r of rows) store.saveMarketListing({ ...r, lotId: lot.id, matchReason: 'cost entered by hand' });
    });
    this.queueJudging(rows.map((r) => r.key));
    const pending = this.pendingByKey();
    return rows.map((r) => this.row(store.getMarketListing(r.key)!, pending));
  }

  // --- proposals --------------------------------------------------------------------------

  private supersede(key: string): void {
    for (const p of this.d.store.listProposals()) {
      if (p.status === 'pending' && p.listingKey === key) {
        this.d.store.saveProposal({ ...p, status: 'superseded', decidedAt: this.now().toISOString(), note: 'Replaced by a newer suggestion.' });
      }
    }
  }

  proposeReprice(key: string, price: number | null): ListingProposal {
    const sl = this.stored(key);
    const refusal = editRefusal(sl.listing.status, sl.listing.statusLabel);
    if (refusal) throw new ValidationError(refusal);
    const before = valuesOf(sl.listing);
    if (!before) throw new ValidationError('This listing has no media condition, so it can\'t be written back safely. Fix it on the marketplace first.');
    const j = this.d.store.latestJudgment(key);
    const current = j && j.price.value === before.price ? j : null;
    const target = price ?? current?.recommendedPrice ?? null;
    if (target === null) throw new ValidationError('There\'s no recommended price for this listing. Enter the price you want.');
    const after: ListingValues = { ...before, price: Math.round(target * 100) / 100 };
    const problems = listingValueProblems(after);
    if (problems.length) throw new ValidationError(problems.join('; '));
    if (after.price === before.price) throw new ValidationError('That\'s already the price.');
    const cost = sl.lotId ? this.d.store.getLot(sl.lotId)?.unitCost ?? null : null;
    this.supersede(key);
    const p: ListingProposal = {
      id: this.d.store.newId('prop'), kind: 'reprice', marketplace: this.mp, createdAt: this.now().toISOString(), status: 'pending',
      listingKey: key, lotId: sl.lotId, title: titleOf(sl.listing), before, after, draft: null,
      netBefore: netAt(before.price, cost, this.schedule), netAfter: netAt(after.price, cost, this.schedule),
      verdictBefore: current?.verdict ?? null, verdictAfter: current ? verdictAt(after.price, current) : null,
      judgmentId: current?.id ?? null, revertOf: null, decidedAt: null, note: null, lastDryRun: null,
    };
    this.d.store.saveProposal(p);
    return p;
  }

  proposeCreate(draft: ListingDraft): ListingProposal {
    if (draft.marketplace !== this.mp) throw new ValidationError(`this server lists on ${this.d.adapter.label}`);
    const lot = this.d.store.getLot(draft.lotId);
    if (!lot) throw new NotFound(`lot ${draft.lotId}`);
    const left = remainingQuantity(lot);
    const live = this.d.store.listMarketListings(this.mp).filter((s) => s.lotId === lot.id && (s.listing.status === 'for-sale' || s.listing.status === 'draft')).length;
    const queued = this.d.store.listProposals().filter((p) => p.status === 'pending' && p.kind === 'create' && p.lotId === lot.id).length;
    if (left - live - queued <= 0) throw new ValidationError(`Every copy left in this lot (${left}) already has a listing or a pending one.`);
    const itemId = this.itemIdForLot(lot);
    if (!itemId) throw new ValidationError(`Link the lot to its exact ${this.d.adapter.label} release first.`);
    if (draft.itemId !== itemId) throw new ValidationError('The draft is for a different release from the lot.');
    const after: ListingValues = {
      price: draft.price, currency: draft.currency, condition: draft.condition, sleeveCondition: draft.sleeveCondition,
      comments: draft.comments, allowOffers: draft.allowOffers, status: draft.status,
    };
    const problems = listingValueProblems(after);
    if (problems.length) throw new ValidationError(problems.join('; '));
    const p: ListingProposal = {
      id: this.d.store.newId('prop'), kind: 'create', marketplace: this.mp, createdAt: this.now().toISOString(), status: 'pending',
      listingKey: null, lotId: lot.id, title: `${lot.release.artist} — ${lot.release.title}`, before: null, after, draft,
      netBefore: null, netAfter: netAt(draft.price, lot.unitCost, this.schedule), verdictBefore: null, verdictAfter: null,
      judgmentId: null, revertOf: null, decidedAt: null, note: draft.status === 'for-sale' ? 'Publishes as For Sale.' : 'Creates a Draft (not visible to buyers).', lastDryRun: null,
    };
    this.d.store.saveProposal(p);
    return p;
  }

  /** Propose putting back the values an applied write changed. Goes through the same queue. */
  proposeRevert(writeId: string): ListingProposal {
    const w = this.d.store.getWrite(writeId);
    if (!w) throw new NotFound(`write ${writeId}`);
    if (w.result.dryRun || !w.result.ok) throw new ValidationError('Only a write that was actually applied can be reverted.');
    if (w.kind === 'create' || !w.listingKey || !w.before) {
      throw new ValidationError('A new listing can\'t be reverted from here: FlipScore never deletes listings. End it on the marketplace by hand.');
    }
    const sl = this.stored(w.listingKey);
    const refusal = editRefusal(sl.listing.status, sl.listing.statusLabel);
    if (refusal) throw new ValidationError(refusal);
    const before = valuesOf(sl.listing);
    if (!before) throw new ValidationError('This listing has no media condition.');
    const changed = patchBetween(w.before, w.after);
    const back: ListingPatch = Object.fromEntries(Object.keys(changed).map((k) => [k, w.before![k as keyof ListingValues]]));
    const after = applyPatch(before, back);
    if (JSON.stringify(after) === JSON.stringify(before)) throw new ValidationError('The listing already has the old values.');
    const cost = sl.lotId ? this.d.store.getLot(sl.lotId)?.unitCost ?? null : null;
    const j = this.d.store.latestJudgment(w.listingKey);
    const current = j && j.price.value === before.price ? j : null;
    this.supersede(w.listingKey);
    const p: ListingProposal = {
      id: this.d.store.newId('prop'), kind: 'revert', marketplace: this.mp, createdAt: this.now().toISOString(), status: 'pending',
      listingKey: w.listingKey, lotId: sl.lotId, title: w.title, before, after, draft: null,
      netBefore: netAt(before.price, cost, this.schedule), netAfter: netAt(after.price, cost, this.schedule),
      verdictBefore: current?.verdict ?? null, verdictAfter: current ? verdictAt(after.price, current) : null,
      judgmentId: current?.id ?? null, revertOf: w.id, decidedAt: null, note: `Reverts the change made ${w.at.slice(0, 10)}.`, lastDryRun: null,
    };
    this.d.store.saveProposal(p);
    return p;
  }

  reject(id: string): ListingProposal {
    const p = this.d.store.getProposal(id);
    if (!p) throw new NotFound(`proposal ${id}`);
    if (p.status !== 'pending') throw new ValidationError(`This proposal is already ${p.status}.`);
    const next: ListingProposal = { ...p, status: 'rejected', decidedAt: this.now().toISOString() };
    this.d.store.saveProposal(next);
    return next;
  }

  /** Approve proposals one at a time, in the order given. Dry runs unless writes are enabled. */
  async approve(ids: readonly string[]): Promise<ApproveResult[]> {
    const out: ApproveResult[] = [];
    for (const id of [...new Set(ids)]) out.push(await this.approveOne(id));
    return out;
  }

  private async approveOne(id: string): Promise<ApproveResult> {
    const { store, adapter } = this.d;
    const p = store.getProposal(id);
    const refuse = (error: string): ApproveResult => ({ proposalId: id, ok: false, dryRun: this.writeMode !== 'live', error, writeId: null, request: null });
    if (!p) return refuse(`proposal ${id} not found`);
    if (p.status !== 'pending') return refuse(`This proposal is already ${p.status}.`);
    const dryRun = this.writeMode !== 'live';

    let result: WriteResult;
    let sl: StoredListing | null = null;
    if (p.kind === 'create') {
      result = await adapter.createListing(p.draft!, { dryRun });
    } else {
      sl = store.getMarketListing(p.listingKey!);
      if (!sl) return refuse('The listing is no longer in FlipScore. Re-import.');
      const cur = valuesOf(sl.listing);
      if (!cur || !p.before || cur.price !== p.before.price || cur.status !== p.before.status || cur.condition !== p.before.condition) {
        const failed = { ...p, status: 'failed' as const, decidedAt: this.now().toISOString(), note: 'The listing changed since this was proposed. Suggest again.' };
        store.saveProposal(failed);
        return refuse(failed.note);
      }
      result = await adapter.updateListing(sl.listing.listingId, patchBetween(p.before, p.after), { dryRun, current: sl.listing, expected: p.before });
    }

    const at = this.now().toISOString();
    const write: MarketplaceWrite = {
      id: store.newId('wr'), at, marketplace: this.mp, proposalId: p.id, kind: p.kind, listingKey: p.listingKey,
      title: p.title, before: p.before, after: p.after, result,
    };
    store.insertWrite(write);

    if (result.dryRun) {
      store.saveProposal({ ...p, lastDryRun: result, note: result.ok ? p.note : result.error });
    } else if (result.ok) {
      store.transaction(() => {
        store.saveProposal({ ...p, status: 'applied', decidedAt: at, note: p.note });
        if (sl && p.kind !== 'create') {
          const l = sl.listing;
          const a = p.after;
          store.saveMarketListing({
            ...sl,
            listing: { ...l, price: { value: a.price, currency: a.currency }, condition: a.condition, sleeveCondition: a.sleeveCondition, comments: a.comments, allowOffers: a.allowOffers },
            priceChangedAt: a.price !== l.price.value ? at : sl.priceChangedAt,
          });
          if (a.price !== l.price.value) this.recordOutcome(sl.key, 'repriced', a.price, 'flipscore');
        }
        if (p.kind === 'create' && result.listingId && p.draft) this.saveCreated(p.draft, result.listingId, at);
      });
      if (sl) this.queueJudging([sl.key]);
    } else {
      store.saveProposal({ ...p, status: 'failed', decidedAt: at, note: result.error });
    }
    return { proposalId: p.id, ok: result.ok, dryRun: result.dryRun, error: result.error, writeId: write.id, request: result.request };
  }

  /** A listing FlipScore just created, until the next import brings the real one. */
  private saveCreated(d: ListingDraft, listingId: string, at: string): void {
    const lot = this.d.store.getLot(d.lotId);
    if (!lot) return;
    const r = lot.release;
    const listing: MarketListing = {
      marketplace: this.mp, listingId, status: d.status, statusLabel: d.status === 'for-sale' ? 'For Sale' : 'Draft',
      price: { value: d.price, currency: d.currency }, condition: d.condition, sleeveCondition: d.sleeveCondition, postedAt: at,
      comments: d.comments, allowOffers: d.allowOffers,
      item: { marketplace: this.mp, itemId: d.itemId, artist: r.artist, title: r.title, format: r.variant, year: null, catalogNumber: null, thumb: null, url: null },
      url: null,
      owner: { location: null, externalId: d.lotId, weight: null, formatQuantity: null, quantity: null },
    };
    this.d.store.saveMarketListing({ key: listingKey(this.mp, listingId), listing, lotId: lot.id, matchReason: 'created by FlipScore', firstSeen: at, lastSeen: at, priceChangedAt: null });
  }

  /** A judgment for a listing you haven't made yet, to prefill a draft. Not logged. */
  async previewDraft(lotId: string, condition: ListingValues['condition']): Promise<JudgmentBody> {
    const lot = this.d.store.getLot(lotId);
    if (!lot) throw new NotFound(`lot ${lotId}`);
    const itemId = this.itemIdForLot(lot);
    if (!itemId) throw new ValidationError(`Link the lot to its exact ${this.d.adapter.label} release first.`);
    const r = lot.release;
    const item = { marketplace: this.mp, itemId, artist: r.artist, title: r.title, format: r.variant, year: null, catalogNumber: null, thumb: null, url: null };
    const signals = await this.d.adapter.getMarketSignals(item);
    const listing: MarketListing = {
      marketplace: this.mp, listingId: 'draft', status: 'draft', statusLabel: 'Draft', price: { value: lot.listedPrice ?? 1, currency: 'USD' },
      condition, sleeveCondition: null, postedAt: null, comments: '', allowOffers: false, item, url: null,
      owner: { location: null, externalId: lot.id, weight: null, formatQuantity: null, quantity: null },
    };
    return judgeListing({
      listing, signals, costBasis: lot.unitCost, ownSales: this.ownSalesFor(itemId, 'USD'), feeSchedule: this.schedule,
      now: this.now(), staleAfterDays: this.d.config.listingStaleDays, priceChangedAt: null,
    });
  }
}

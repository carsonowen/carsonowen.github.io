/**
 * Application service: everything the API does, independent of HTTP.
 */

import type { DropPatch, ListingCostInput, LotPatch, NewDrop, NewLot, NewSale, ResolveReport } from '../src/data/inputs';
import { DEFAULT_COST_ASSUMPTIONS, costBasisForRetail } from '../src/lib/assumptions';
import { netProceeds, roundCents } from '../src/lib/economics';
import { remainingQuantity, soldQuantity } from '../src/lib/lots';
import { ASKING_PRICE_DISCOUNT, scoreDrop } from '../src/lib/model';
import { noFetchSourceFor } from '../src/lib/sources';
import type {
  ApproveResult, Comparable, ConnectionStatus, DiscogsMatch, Drop, DropDraft, DropSource, DropSourceRef, ImportReport, InventoryLot,
  ListingDetail, ListingDraft, ListingJudgment, ListingProposal, ListingRow, LotSale, MarketDepth, MarketplaceStatus, MarketplaceWrite,
  MediaGrade, Prediction, PredictionOutcome, ScoredDrop, SourceEvent, SourceStatus, Valuation, WriteMode,
} from '../src/types';
import type { JudgmentBody } from '../src/lib/judge';
import { ListingsService } from './listings';
import type { MarketplaceAdapter } from './marketplace/adapter';
import type { DropMonitor } from './monitor';
import type { ServerConfig } from './config';
import type { Store } from './db';
import type { DiscogsClient } from './discogs';
import type { EbayClient } from './ebay';
import type { StoreImporter } from './stores';
import { ValidationError } from './validate';
import { Conflict, NotFound } from './errors';

export { Conflict, NotFound, TooSoon } from './errors';

const DAY = 86_400_000;
/** How long after a drop the market outcome is measured. */
export const OUTCOME_DELAY_DAYS = 30;
const Z80 = 1.2816;

export interface ServiceDeps {
  store: Store;
  config: ServerConfig;
  discogs: DiscogsClient;
  ebay: EbayClient;
  stores: StoreImporter;
  monitor: DropMonitor;
  /** The source registry (drop_sources.json), current as of each call. */
  registry: () => readonly DropSource[];
  /** Why the registry file couldn't be read, if it couldn't. */
  registryError?: () => string | null;
  /** The marketplace listings are imported from and written to. */
  marketplace: MarketplaceAdapter;
  /** 'demo' when the marketplace is the mock adapter. */
  marketplaceWriteMode?: WriteMode;
  now?: () => Date;
  log?: (msg: string) => void;
  /** 'browser' = the web version, running in a Web Worker (no monitor, eBay or store pages). */
  runtime?: 'server' | 'browser';
  /** The shared drops feed, as this side sees it. */
  feedStatus?: () => { enabled: boolean; note: string };
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class FlipService {
  private readonly now: () => Date;
  /** Listing assistance (import, judge, propose, approve). */
  readonly listings: ListingsService;

  constructor(private readonly d: ServiceDeps) {
    this.now = d.now ?? (() => new Date());
    this.listings = new ListingsService({
      store: d.store,
      adapter: d.marketplace,
      config: d.config,
      username: d.config.discogsUsername,
      recordLotSale: (lotId, sale) => void this.recordSale(lotId, sale),
      addLot: (lot) => this.addLot(lot),
      now: d.now,
      log: d.log,
      writeModeOverride: d.marketplaceWriteMode,
    });
  }

  /** The drop monitor (scheduling lives there; tests drive it directly). */
  get monitor(): DropMonitor {
    return this.d.monitor;
  }

  status(): ConnectionStatus {
    const { discogs, ebay } = this.d;
    const web = this.d.runtime === 'browser';
    const feed = this.d.feedStatus?.() ?? { enabled: false, note: 'Not publishing (set FEED_PUBLISH=true with the Supabase keys in .env).' };
    if (web) {
      return {
        mode: 'pages',
        discogs: {
          enabled: discogs.authenticated,
          authenticated: discogs.authenticated,
          note: discogs.authenticated
            ? 'Token set (kept in this browser): comparables, search, market depth, price suggestions and your listings.'
            : 'No token yet. Add yours on the Setup page.',
        },
        ebay: { enabled: false, soldData: false, note: 'Not in the web version: eBay blocks browser access and needs a secret key.' },
        storeImport: { enabled: false, note: 'Not in the web version: stores block browsers from reading their pages. Enter drop details by hand.' },
        monitor: { enabled: false, note: "The web version doesn't poll stores itself. Drops arrive from the shared feed." },
        feed,
      };
    }
    return {
      mode: 'live',
      discogs: {
        enabled: discogs.authenticated,
        authenticated: discogs.authenticated,
        note: discogs.authenticated
          ? 'Token set: comparables, search, market depth and price suggestions.'
          : 'No token. Discogs requires one for all API access, so drops can be linked (paste a URL) but not scored from Discogs.',
      },
      ebay: {
        enabled: ebay.enabled,
        soldData: ebay.soldData,
        note: !ebay.enabled
          ? 'Not configured (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET).'
          : ebay.soldData
            ? 'Active listings + sold items (Marketplace Insights).'
            : 'Active listings only. Sold data needs Marketplace Insights approval.',
      },
      storeImport: { enabled: true, note: 'Shopify product JSON, else schema.org page data.' },
      monitor: this.monitorStatus(),
      feed,
    };
  }

  private monitorStatus(): ConnectionStatus['monitor'] {
    const err = this.d.registryError?.();
    const enabled = this.d.registry().filter((s) => s.enabled);
    if (err) return { enabled: false, note: `drop_sources.json can't be read: ${err}` };
    if (!this.d.monitor.userAgent) {
      return { enabled: false, note: `Paused: set FLIPSCORE_CONTACT_EMAIL in .env. ${enabled.length} source(s) enabled.` };
    }
    return enabled.length
      ? { enabled: true, note: `Polling ${enabled.length} enabled source(s) from drop_sources.json.` }
      : { enabled: false, note: 'No sources enabled. Read a store\'s terms, then set "enabled": true in drop_sources.json.' };
  }

  // --- Drops -------------------------------------------------------------------

  listDrops(): ScoredDrop[] {
    return this.d.store.listDrops().map((x) => this.d.store.scoredDrop(x));
  }

  getDrop(id: string): ScoredDrop {
    const drop = this.d.store.getDrop(id);
    if (!drop) throw new NotFound(`drop ${id}`);
    return this.d.store.scoredDrop(drop);
  }

  importDrop(url: string): Promise<DropDraft> {
    const noFetch = noFetchSourceFor(url, this.d.registry());
    if (noFetch) {
      return Promise.reject(new ValidationError(
        `${noFetch.name} is announcement-only in drop_sources.json, so its pages are never fetched. Enter the details by hand (Sources → Add lead).`,
      ));
    }
    return this.d.stores.importUrl(url);
  }

  async createDrop(input: NewDrop): Promise<ScoredDrop> {
    const { leadSourceId, ...rest } = input;
    let source: DropSourceRef | null = null;
    if (leadSourceId) {
      const src = this.d.registry().find((x) => x.id === leadSourceId);
      if (!src) throw new ValidationError(`unknown source ${leadSourceId}`);
      source = { sourceId: src.id, sourceName: src.name, via: 'lead', firstEvent: null, detectedAt: this.now().toISOString() };
    }
    const drop: Drop = { id: this.d.store.newId('drp'), ...rest, source };
    this.d.store.saveDrop(drop);
    return this.score(drop);
  }

  updateDrop(id: string, patch: DropPatch): ScoredDrop {
    const cur = this.d.store.getDrop(id);
    if (!cur) throw new NotFound(`drop ${id}`);
    const next: Drop = { ...cur, ...patch, release: { ...cur.release, ...(patch.release ?? {}) } };
    this.d.store.saveDrop(next);
    return this.d.store.scoredDrop(next);
  }

  async rescore(id: string): Promise<ScoredDrop> {
    const drop = this.d.store.getDrop(id);
    if (!drop) throw new NotFound(`drop ${id}`);
    return this.score(drop);
  }

  /** Gather evidence, score, and log an immutable prediction. */
  private async score(input: Drop): Promise<ScoredDrop> {
    const { store, discogs, ebay } = this.d;
    let drop = input;
    const notes: string[] = [];
    let market: MarketDepth | null = null;

    // Fill in the album from the exact release, if only the release is linked.
    if (drop.release.discogsReleaseId && !drop.release.discogsMasterId && discogs.authenticated) {
      try {
        const r = await discogs.getRelease(drop.release.discogsReleaseId);
        if (r.master_id) {
          drop = { ...drop, release: { ...drop.release, discogsMasterId: r.master_id } };
          store.saveDrop(drop);
        }
      } catch (e) {
        notes.push(`Discogs release lookup failed (${errMsg(e)}).`);
      }
    }
    const r = drop.release;
    if (!discogs.authenticated && !ebay.enabled) {
      store.setScoreError(drop.id, 'No data sources configured. Add DISCOGS_TOKEN (Discogs requires one) or eBay keys to .env, restart, then score.');
      return store.scoredDrop(drop);
    }
    if (!r.discogsMasterId && !ebay.enabled) {
      store.setScoreError(drop.id, 'Link this drop to its album on Discogs to find comparables. Nothing to score from yet.');
      return store.scoredDrop(drop);
    }

    const comps: Comparable[] = [];
    if (r.discogsReleaseId && discogs.authenticated) {
      try {
        market = await discogs.marketDepth(r.discogsReleaseId);
      } catch (e) {
        notes.push(`Discogs market depth unavailable (${errMsg(e)}).`);
      }
    }
    if (r.discogsMasterId && !discogs.authenticated) notes.push('Discogs skipped: no token.');
    if (r.discogsMasterId && discogs.authenticated) {
      try {
        comps.push(
          ...(await discogs.comparables({
            masterId: r.discogsMasterId,
            excludeReleaseId: r.discogsReleaseId,
            dropVariant: r.variant,
            dropYear: new Date(drop.dropTime).getUTCFullYear(),
          })),
        );
      } catch (e) {
        notes.push(`Discogs comparables unavailable (${errMsg(e)}).`);
      }
    }
    if (ebay.enabled) {
      try {
        const c = await ebay.comparable(r);
        if (c) comps.push(c);
      } catch (e) {
        notes.push(`eBay unavailable (${errMsg(e)}).`);
      }
    }

    const result = scoreDrop({ release: r, retailPrice: drop.retailPrice, comparables: comps, scoredFor: 'discogs', market });
    if (!result.score) {
      store.setScoreError(drop.id, [result.reason, ...notes].join(' '));
      return store.scoredDrop(drop);
    }
    const score = notes.length ? { ...result.score, reasoning: `${result.score.reasoning} ${notes.join(' ')}` } : result.score;
    store.insertPrediction({
      id: store.newId('pred'),
      dropId: drop.id,
      predictedAt: this.now().toISOString(),
      release: r,
      costBasis: costBasisForRetail(drop.retailPrice),
      platform: 'discogs',
      score,
    });
    store.setScoreError(drop.id, null);
    return store.scoredDrop(drop);
  }

  // --- Drop sources (monitor) ---------------------------------------------------

  listSources(): SourceStatus[] {
    return this.d.monitor.statuses();
  }

  listSourceEvents(q: { sourceId?: string; dropId?: string; limit?: number }): SourceEvent[] {
    return this.d.monitor.events(q);
  }

  private sourceStatus(id: string): SourceStatus {
    const s = this.d.monitor.statuses().find((x) => x.source.id === id);
    if (!s) throw new NotFound(`source ${id}`);
    return s;
  }

  async pollSourceNow(id: string): Promise<SourceStatus> {
    await this.d.monitor.pollNow(id);
    return this.sourceStatus(id);
  }

  clearSourceBlock(id: string): SourceStatus {
    this.d.monitor.clearBlock(id);
    return this.sourceStatus(id);
  }

  // --- Discogs linking ----------------------------------------------------------

  searchDiscogs(q: string): Promise<DiscogsMatch[]> {
    return this.d.discogs.search(q, 'master');
  }

  resolveDiscogs(url: string): Promise<DiscogsMatch> {
    return this.d.discogs.resolveUrl(url);
  }

  // --- Inventory ------------------------------------------------------------------

  listLots(): InventoryLot[] {
    return this.d.store.listLots();
  }

  private lot(id: string): InventoryLot {
    const lot = this.d.store.getLot(id);
    if (!lot) throw new NotFound(`lot ${id}`);
    return lot;
  }

  addLot(input: NewLot): InventoryLot {
    if (input.dropId && !this.d.store.getDrop(input.dropId)) throw new ValidationError(`drop ${input.dropId} does not exist`);
    const lot: InventoryLot = { id: this.d.store.newId('lot'), ...input, sales: [] };
    this.d.store.saveLot(lot);
    return lot;
  }

  updateLot(id: string, patch: LotPatch): InventoryLot {
    const cur = this.lot(id);
    if (patch.quantity !== undefined && patch.quantity < soldQuantity(cur)) {
      throw new ValidationError(`quantity can't go below the ${soldQuantity(cur)} already sold`);
    }
    const next = { ...cur, ...patch };
    this.d.store.saveLot(next);
    return next;
  }

  deleteLot(id: string): void {
    if (!this.d.store.deleteLot(id)) throw new NotFound(`lot ${id}`);
  }

  recordSale(lotId: string, input: NewSale): InventoryLot {
    const cur = this.lot(lotId);
    const left = remainingQuantity(cur);
    if (input.quantity > left) throw new ValidationError(`only ${left} left in this lot`);
    const sale: LotSale = { id: this.d.store.newId('sale'), ...input };
    const next: InventoryLot = { ...cur, sales: [...cur.sales, sale] };
    this.d.store.saveLot(next);
    if (cur.dropId) this.recordOwnSaleOutcome(cur, sale);
    return next;
  }

  deleteSale(lotId: string, saleId: string): InventoryLot {
    const cur = this.lot(lotId);
    if (!cur.sales.some((s) => s.id === saleId)) throw new NotFound(`sale ${saleId}`);
    // Note: an own-sale outcome already appended to a prediction stays (append-only).
    const next = { ...cur, sales: cur.sales.filter((s) => s.id !== saleId) };
    this.d.store.saveLot(next);
    return next;
  }

  /** First sale from a lot bought at a drop resolves that drop's latest prediction. */
  private recordOwnSaleOutcome(lot: InventoryLot, sale: LotSale): void {
    const p = this.d.store.latestPredictionForDrop(lot.dropId!);
    if (!p || p.outcome) return;
    const a = DEFAULT_COST_ASSUMPTIONS;
    const net = netProceeds({
      salePrice: sale.unitPrice, shippingCharged: sale.shippingChargedPerUnit, shipping: a.outboundPostage,
      supplies: a.supplies, platform: sale.platform,
    });
    const realizedNet = roundCents(net - lot.unitCost);
    this.d.store.appendOutcome(p.id, {
      recordedAt: sale.date, source: 'own-sale', salePrice: sale.unitPrice, platform: sale.platform,
      netProceeds: net, realizedNet, profited: realizedNet > 0,
      note: lot.quantity > 1 ? `First sale from a lot of ${lot.quantity}.` : null,
    });
  }

  /** Current value per copy for each lot with copies left. */
  async valuations(): Promise<Record<string, Valuation>> {
    const out: Record<string, Valuation> = {};
    const asOf = this.now().toISOString();
    for (const lot of this.d.store.listLots()) {
      if (remainingQuantity(lot) <= 0) continue;
      const id = lot.release.discogsReleaseId;
      if (id && this.d.discogs.authenticated) {
        try {
          const ev = await this.d.discogs.priceEvidence(id, asOf.slice(0, 10));
          const sugg = ev.sales.find((s) => s.kind === 'suggested');
          const ask = ev.sales.find((s) => s.kind === 'asking');
          const [center, sigma, confidence, basis] = sugg
            ? [sugg.price, 0.22, 'medium' as const, 'Discogs NM price suggestion']
            : ask
              ? [ask.price * ASKING_PRICE_DISCOUNT, 0.4, 'low' as const, `lowest Discogs listing, discounted ${Math.round((1 - ASKING_PRICE_DISCOUNT) * 100)}%`]
              : [null, 0, 'low' as const, ''];
          if (center) {
            out[lot.id] = {
              low: Math.floor(center * Math.exp(-Z80 * sigma)),
              high: Math.ceil(center * Math.exp(Z80 * sigma)),
              confidence, asOf, basis: `${basis}${ev.market.numForSale !== null ? ` · ${ev.market.numForSale} listed` : ''}`,
            };
            continue;
          }
        } catch {
          /* fall back below */
        }
      }
      const p = lot.dropId ? this.d.store.latestPredictionForDrop(lot.dropId) : null;
      if (p) {
        out[lot.id] = { low: p.score.predictedLow, high: p.score.predictedHigh, confidence: p.score.confidence, asOf, basis: 'original flip score (no live market data)' };
      }
    }
    return out;
  }

  // --- Marketplace listings ------------------------------------------------------------

  marketplaceStatus(): MarketplaceStatus { return this.listings.status(); }
  listListings(): ListingRow[] { return this.listings.rows(); }
  getListing(key: string): Promise<ListingDetail> { return this.listings.detail(key); }
  importListings(): Promise<ImportReport> { return this.listings.importNow(); }
  setListingCost(input: ListingCostInput): ListingRow[] { return this.listings.setCost(input); }
  listJudgments(): ListingJudgment[] { return this.listings.judgments(); }
  listProposals(): ListingProposal[] { return this.listings.proposals(); }
  listWrites(): MarketplaceWrite[] { return this.listings.writes(); }
  proposeReprice(key: string, price: number | null): ListingProposal { return this.listings.proposeReprice(key, price); }
  proposeListing(draft: ListingDraft): ListingProposal { return this.listings.proposeCreate(draft); }
  proposeRevert(writeId: string): ListingProposal { return this.listings.proposeRevert(writeId); }
  rejectProposal(id: string): ListingProposal { return this.listings.reject(id); }
  approveProposals(ids: readonly string[]): Promise<ApproveResult[]> { return this.listings.approve(ids); }
  previewDraft(lotId: string, condition: MediaGrade): Promise<JudgmentBody> { return this.listings.previewDraft(lotId, condition); }

  // --- Track record ------------------------------------------------------------------

  listPredictions(): Prediction[] {
    return this.d.store.listPredictions();
  }

  appendOutcome(id: string, outcome: PredictionOutcome): Prediction {
    const p = this.d.store.getPrediction(id);
    if (!p) throw new NotFound(`prediction ${id}`);
    if (p.outcome) throw new Conflict(`prediction ${id} already has an outcome; outcomes are append-only`);
    return this.d.store.appendOutcome(id, outcome)!;
  }

  /**
   * Record market outcomes for drops at least OUTCOME_DELAY_DAYS old that you
   * didn't sell yourself. Uses the Discogs NM price suggestion for the exact
   * pressing, which needs a token and the drop linked to its Discogs release.
   */
  async resolveDue(): Promise<ResolveReport> {
    const report: ResolveReport = { resolved: 0, skipped: [] };
    const now = this.now();
    for (const drop of this.d.store.listDrops()) {
      const p = this.d.store.latestPredictionForDrop(drop.id);
      if (!p || p.outcome) continue;
      if (now.getTime() - Date.parse(drop.dropTime) < OUTCOME_DELAY_DAYS * DAY) continue;
      const label = `${drop.release.artist} — ${drop.release.title}`;
      if (!drop.release.discogsReleaseId) {
        report.skipped.push({ id: p.id, reason: `${label}: link the drop to its exact Discogs release first.` });
        continue;
      }
      if (!this.d.discogs.authenticated) {
        report.skipped.push({ id: p.id, reason: `${label}: needs DISCOGS_TOKEN for price suggestions.` });
        continue;
      }
      try {
        const ev = await this.d.discogs.priceEvidence(drop.release.discogsReleaseId, now.toISOString().slice(0, 10));
        const sugg = ev.sales.find((s) => s.kind === 'suggested');
        if (!sugg) {
          report.skipped.push({ id: p.id, reason: `${label}: Discogs has no price suggestion yet.` });
          continue;
        }
        const a = DEFAULT_COST_ASSUMPTIONS;
        const net = netProceeds({ salePrice: sugg.price, shipping: a.outboundPostage, supplies: a.supplies, platform: 'discogs' });
        const realizedNet = roundCents(net - p.costBasis);
        this.d.store.appendOutcome(p.id, {
          recordedAt: now.toISOString(), source: 'discogs-suggestion-30d', salePrice: sugg.price, platform: 'discogs',
          netProceeds: net, realizedNet, profited: realizedNet > 0,
          note: 'Discogs NM price suggestion, not a realised sale.',
        });
        report.resolved++;
      } catch (e) {
        report.skipped.push({ id: p.id, reason: `${label}: ${errMsg(e)}` });
      }
    }
    return report;
  }
}

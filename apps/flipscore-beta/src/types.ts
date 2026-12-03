/**
 * Domain types shared by the economics module, the model, the repository
 * interface, every adapter (mock + live), the server, and the screens.
 *
 * Money is US dollars as `number`. Dates are ISO-8601 strings.
 */

export type Platform = 'discogs' | 'ebay';

export type Confidence = 'low' | 'medium' | 'high';

export type DropStatus = 'upcoming' | 'live' | 'sold-out';

export interface Release {
  readonly artist: string;
  readonly title: string;
  readonly label: string;
  /** Colourway / edition, e.g. "clear w/ splatter". */
  readonly variant: string;
  /** Often unannounced — null means unknown, not "unlimited". */
  readonly pressingSize: number | null;
  readonly releaseDate: string;
  /** The exact pressing on Discogs, once it exists there. */
  readonly discogsReleaseId: number | null;
  /** The album on Discogs: links every pressing/variant of it. Drives comparables. */
  readonly discogsMasterId: number | null;
}

export type PurchaseLimitScope = 'order' | 'customer' | 'household' | 'account';

/** How many a store lets one buyer purchase. */
export interface PurchaseLimit {
  readonly max: number;
  readonly scope: PurchaseLimitScope;
  /** 'parsed' = read from the store page; 'manual' = entered by you. */
  readonly source: 'parsed' | 'manual';
  /** The sentence it was parsed from, so you can check it. */
  readonly evidence: string | null;
}

export interface Drop {
  readonly id: string;
  readonly release: Release;
  readonly retailPrice: number;
  readonly storeName: string;
  readonly storeUrl: string;
  readonly dropTime: string;
  readonly status: DropStatus;
  /** null = no limit found. Not the same as "no limit": check the store. */
  readonly purchaseLimit: PurchaseLimit | null;
  /** Set when the drop came from the source registry (monitor or a lead). */
  readonly source?: DropSourceRef | null;
}

/**
 * One price observation behind a comparable.
 *  - sold: a completed sale (strongest evidence)
 *  - suggested: a platform's price suggestion derived from its sales history
 *  - asking: a current listing price (weakest; sellers ask high)
 */
export type EvidenceKind = 'sold' | 'suggested' | 'asking';

export interface ComparableSale {
  readonly date: string;
  readonly price: number;
  readonly platform: Platform;
  readonly kind: EvidenceKind;
  /** e.g. "Near Mint (NM or M-)" */
  readonly condition?: string;
}

/** Current market depth for a pressing, where known. */
export interface MarketDepth {
  readonly numForSale: number | null;
  readonly lowestPrice: number | null;
  readonly have: number | null;
  readonly want: number | null;
}

/** A past variant the prediction was derived from, with its price evidence. */
export interface Comparable {
  readonly release: Release;
  readonly retailPrice: number | null;
  /** How similar the model judged this comp to be (0-1). */
  readonly similarity: number;
  readonly sales: readonly ComparableSale[];
  readonly market?: MarketDepth | null;
  /** Where to look at it yourself. */
  readonly url?: string | null;
}

export interface FlipScore {
  /** Predicted resale price range per copy (gross sale price, before fees). */
  readonly predictedLow: number;
  readonly predictedHigh: number;
  /** Probability (0-1) that a sale at market nets more than cost. */
  readonly probabilityOfProfit: number;
  readonly confidence: Confidence;
  /** The platform the probability was scored against (fees differ). */
  readonly scoredFor: Platform;
  readonly comparables: readonly Comparable[];
  readonly reasoning: string;
  /** For low-confidence calls: the assumptions the call rests on. */
  readonly whatWouldHaveToBeTrue: readonly string[];
  /** Market depth for this exact pressing, if it already exists on Discogs. */
  readonly market?: MarketDepth | null;
}

export interface ScoredDrop {
  readonly drop: Drop;
  /** null until there's enough evidence to score (e.g. no Discogs link yet). */
  readonly score: FlipScore | null;
  /** Why it's unscored, when it is. */
  readonly unscoredReason?: string | null;
}

// ---------------------------------------------------------------------------
// Inventory: lots, so 10 copies of one record are one row, sold off over time
// ---------------------------------------------------------------------------

export interface LotSale {
  readonly id: string;
  readonly quantity: number;
  /** Price per copy (item only). */
  readonly unitPrice: number;
  /** Shipping the buyer paid per copy. */
  readonly shippingChargedPerUnit: number;
  readonly platform: Platform;
  readonly date: string;
}

export interface InventoryLot {
  readonly id: string;
  readonly release: Release;
  readonly quantity: number;
  /** All-in cost per copy: price + tax + share of inbound shipping. */
  readonly unitCost: number;
  readonly purchaseDate: string;
  /** Where you intend to sell. */
  readonly platform: Platform;
  readonly listedPrice: number | null;
  readonly sales: readonly LotSale[];
  /** The drop it was bought from, if any (links sales back to predictions). */
  readonly dropId: string | null;
}

export type LotStatus = 'unlisted' | 'listed' | 'partial' | 'sold';

/** Current market estimate per copy. Always a range with a confidence. */
export interface Valuation {
  readonly low: number;
  readonly high: number;
  readonly confidence: Confidence;
  readonly asOf: string;
  readonly basis?: string;
}

// ---------------------------------------------------------------------------
// Track record
// ---------------------------------------------------------------------------

export type OutcomeSource =
  /** You bought and sold it. */
  | 'own-sale'
  /** You passed; outcome is the market median ~30 days after the drop. */
  | 'market-30d-median'
  /** You passed; outcome is Discogs' price suggestion ~30 days after the drop. */
  | 'discogs-suggestion-30d';

export interface PredictionOutcome {
  readonly recordedAt: string;
  readonly source: OutcomeSource;
  readonly salePrice: number;
  readonly platform: Platform;
  readonly netProceeds: number;
  readonly realizedNet: number;
  readonly profited: boolean;
  readonly note: string | null;
}

/**
 * Audit-trail entry. Everything except `outcome` is written once and never
 * changes; `outcome` starts null and can be set exactly once. Re-scoring a
 * drop writes a NEW prediction; the old one stays.
 */
export interface Prediction {
  readonly id: string;
  readonly dropId: string | null;
  readonly predictedAt: string;
  readonly release: Release;
  readonly costBasis: number;
  readonly platform: Platform;
  readonly score: FlipScore;
  readonly outcome: PredictionOutcome | null;
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

export interface ConnectionStatus {
  /** mock = demo data; live = the local server; pages = the web version (runs in this browser). */
  readonly mode: 'mock' | 'live' | 'pages';
  readonly discogs: { readonly enabled: boolean; readonly authenticated: boolean; readonly note: string };
  readonly ebay: { readonly enabled: boolean; readonly soldData: boolean; readonly note: string };
  readonly storeImport: { readonly enabled: boolean; readonly note: string };
  readonly monitor: { readonly enabled: boolean; readonly note: string };
  /** The shared drops feed: publishing (local server) or receiving (web version). */
  readonly feed: { readonly enabled: boolean; readonly note: string };
}

/** One drop as published to the shared feed: the drop, its score history, and why it's unscored. */
export interface FeedDrop {
  readonly drop: Drop;
  /** Oldest first, with outcomes where they've been recorded. */
  readonly predictions: readonly Prediction[];
  readonly unscoredReason: string | null;
}

/** A row of the shared feed table (Supabase: public.feed_drops). */
export interface FeedRow {
  readonly id: string;
  readonly updated_at: string;
  readonly detected_at: string | null;
  readonly payload: FeedDrop;
}

/** What a store-page import produced, for you to check before saving. */
export interface DropDraft {
  readonly release: Release;
  readonly retailPrice: number | null;
  readonly storeName: string;
  readonly storeUrl: string;
  readonly dropTime: string | null;
  readonly status: DropStatus;
  readonly purchaseLimit: PurchaseLimit | null;
  /** Things the importer couldn't determine or wasn't sure about. */
  readonly warnings: readonly string[];
}

/** A Discogs search hit, for linking a drop or lot to Discogs. */
export interface DiscogsMatch {
  readonly type: 'master' | 'release';
  readonly id: number;
  readonly masterId: number | null;
  readonly title: string;
  readonly year: string | null;
  readonly format: string | null;
  readonly label: string | null;
  readonly thumb: string | null;
}

// ---------------------------------------------------------------------------
// Drop monitoring: the source registry (drop_sources.json) and what it finds
// ---------------------------------------------------------------------------

/**
 * shopify_json      = poll the store's public /products.json feed
 * announcement_only = never fetched; leads come from press, newsletters, socials
 * manual            = never fetched; add leads by hand
 */
export type SourceMethod = 'shopify_json' | 'announcement_only' | 'manual';

/** One entry of drop_sources.json. `enabled` is only ever changed by hand. */
export interface DropSource {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly tier: number;
  readonly type: string;
  readonly artists: readonly string[];
  readonly method: SourceMethod;
  readonly platformVerified: boolean;
  /** Minimum minutes between polls. A floor, never a target. */
  readonly pollMinutes: number | null;
  readonly enabled: boolean;
  readonly notes: string;
}

/**
 * disabled          = enabled:false in drop_sources.json
 * manual            = announcement_only / manual: never fetched
 * waiting           = enabled, first poll not done yet
 * ok                = last poll succeeded
 * backing-off       = recent 429/403 or error; next poll pushed back
 * blocked           = auto-disabled after repeated 429/403
 * robots-disallowed = robots.txt disallows the feed for this tool
 * paused            = enabled but the monitor can't run (e.g. no contact email)
 */
export type SourceHealth = 'disabled' | 'manual' | 'waiting' | 'ok' | 'backing-off' | 'blocked' | 'robots-disallowed' | 'paused';

/** A product the vinyl filter dropped, kept so the filter can be tuned. */
export interface FilterDecision {
  readonly productId: number;
  readonly title: string;
  readonly productType: string;
  readonly reason: string;
}

export interface PollSummary {
  readonly at: string;
  readonly pages: number;
  readonly products: number;
  readonly vinylProducts: number;
  readonly events: number;
  /** First successful poll: stored as the baseline, no events emitted. */
  readonly baseline: boolean;
  /** Hit the page cap, so some products weren't seen. */
  readonly truncated: boolean;
  readonly filteredOut: readonly FilterDecision[];
}

/** Result of `npm run verify-sources` for one source. */
export interface SourceVerification {
  readonly checkedAt: string;
  readonly reachable: boolean;
  readonly httpStatus: number | null;
  readonly shopify: 'yes' | 'no' | 'unknown';
  readonly robots: 'allowed' | 'disallowed' | 'no-robots' | 'error';
  readonly note: string;
}

export interface SourceStatus {
  readonly source: DropSource;
  readonly health: SourceHealth;
  readonly healthNote: string;
  readonly lastPollAt: string | null;
  readonly lastOkAt: string | null;
  readonly nextPollAt: string | null;
  readonly consecutiveBlocks: number;
  readonly eventsFound: number;
  readonly lastPoll: PollSummary | null;
  readonly verification: SourceVerification | null;
  /** Fictional source that only exists in the demo build. */
  readonly demo?: boolean;
}

export type SourceEventKind = 'new_product' | 'new_variant' | 'back_in_stock' | 'price_change' | 'sold_out';

export interface SourceEvent {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly kind: SourceEventKind;
  readonly detectedAt: string;
  readonly productId: number;
  readonly variantId: number;
  readonly productTitle: string;
  readonly variantTitle: string;
  readonly url: string;
  readonly price: number;
  readonly previousPrice: number | null;
  readonly available: boolean;
  /** The drop this event created or updated. */
  readonly dropId: string | null;
}

/** Where a drop came from, when it came from the source registry. */
export interface DropSourceRef {
  readonly sourceId: string;
  readonly sourceName: string;
  /** monitor = found by polling the store; lead = entered by hand from that source. */
  readonly via: 'monitor' | 'lead';
  /** What first surfaced it (monitor only). */
  readonly firstEvent: SourceEventKind | null;
  readonly detectedAt: string;
}

// ---------------------------------------------------------------------------
// Marketplace listings: import, judge, propose → review → approve
//
// Everything here is marketplace-agnostic. Discogs is the first adapter; eBay
// and StockX plug in behind the same shapes. Marketplace-specific wording
// (e.g. Discogs' "Near Mint (NM or M-)") lives only inside its adapter.
// ---------------------------------------------------------------------------

export type MarketplaceId = 'discogs' | 'ebay' | 'stockx';

/** Normalised listing status. `statusLabel` keeps the marketplace's own word. */
export type ListingStatus = 'for-sale' | 'draft' | 'expired' | 'sold' | 'suspended' | 'removed' | 'other';

/** Goldmine media grades, used across record marketplaces. */
export type MediaGrade = 'M' | 'NM' | 'VG+' | 'VG' | 'G+' | 'G' | 'F' | 'P';
/** Sleeve grades add three non-grades. */
export type SleeveGrade = MediaGrade | 'generic' | 'not-graded' | 'no-cover';

export interface MoneyAmount {
  readonly value: number;
  /** ISO 4217, e.g. "USD". */
  readonly currency: string;
}

/** The catalogue item a listing is for (a Discogs release; an eBay product later). */
export interface MarketItem {
  readonly marketplace: MarketplaceId;
  /** The marketplace's catalogue id as a string (Discogs release id). */
  readonly itemId: string;
  readonly artist: string;
  readonly title: string;
  readonly format: string;
  readonly year: number | null;
  readonly catalogNumber: string | null;
  readonly thumb: string | null;
  readonly url: string | null;
}

export interface MarketListing {
  readonly marketplace: MarketplaceId;
  readonly listingId: string;
  readonly status: ListingStatus;
  readonly statusLabel: string;
  readonly price: MoneyAmount;
  readonly condition: MediaGrade | null;
  readonly sleeveCondition: SleeveGrade | null;
  readonly postedAt: string | null;
  readonly comments: string;
  readonly allowOffers: boolean;
  readonly item: MarketItem;
  readonly url: string | null;
  /** Owner-only fields, where the marketplace has them. */
  readonly owner: {
    readonly location: string | null;
    readonly externalId: string | null;
    readonly weight: number | null;
    readonly formatQuantity: number | null;
    readonly quantity: number | null;
  };
}

/** One of your own past sales on a marketplace (from orders, read-only). */
export interface OwnSale {
  readonly key: string;
  readonly marketplace: MarketplaceId;
  readonly itemId: string;
  readonly listingId: string | null;
  readonly orderId: string;
  readonly soldAt: string;
  readonly price: MoneyAmount;
  /** Buyer-paid shipping, split evenly across the order's items. */
  readonly shippingPerItem: number;
  readonly condition: MediaGrade | null;
  readonly title: string;
  /** The lot the sale was recorded against, if it matched one. */
  readonly lotId: string | null;
  readonly note: string | null;
}

/** A platform's own price estimate for one grade. NOT a sale price. */
export interface PriceEstimate {
  readonly grade: MediaGrade;
  readonly price: number;
  readonly currency: string;
}

/** Marketplace evidence about one item. Judgments read only this, never raw API responses. */
export interface MarketSignals {
  readonly marketplace: MarketplaceId;
  readonly itemId: string;
  readonly fetchedAt: string;
  /** The platform's estimate per grade (Discogs: price suggestions). [] = none exist; null = unavailable. */
  readonly estimates: readonly PriceEstimate[] | null;
  /** Why `estimates` is null (e.g. seller settings not filled in). */
  readonly estimatesUnavailable: string | null;
  /** Lowest current asking price. `condition` null = the marketplace doesn't say which grade it is. */
  readonly lowestListed: { readonly price: number; readonly currency: string; readonly condition: MediaGrade | null } | null;
  readonly numForSale: number | null;
  readonly blockedFromSale: boolean;
  readonly have: number | null;
  readonly want: number | null;
}

export type ListingVerdict = 'underpriced' | 'in-line' | 'overpriced' | 'stale' | 'cant-judge';

/** Which signal a reasoning line is about, so the UI can tag it. */
export type JudgmentSignal = 'estimate' | 'lowest' | 'competition' | 'have-want' | 'own-sales' | 'age' | 'data';

export interface JudgmentReason {
  readonly signal: JudgmentSignal;
  readonly text: string;
}

export interface JudgmentOutcome {
  readonly recordedAt: string;
  /** sold, or the price changed (by you on the marketplace, or by an approved FlipScore write), or it expired. */
  readonly kind: 'sold' | 'repriced' | 'expired';
  readonly price: number | null;
  readonly via: 'import' | 'flipscore';
  /** The new/sale price sat inside the recommended range. null when there was no range. */
  readonly withinRange: boolean | null;
  /** Repriced to within a few % of the price the tool recommended. null when there was none. */
  readonly followedAdvice: boolean | null;
  readonly daysAfterJudgment: number;
}

/**
 * Audit-trail entry, like a Prediction: written once, never edited; `outcome`
 * starts null and is set at most once.
 */
export interface ListingJudgment {
  readonly id: string;
  readonly listingKey: string;
  readonly marketplace: MarketplaceId;
  readonly listingId: string;
  readonly judgedAt: string;
  readonly item: MarketItem;
  readonly verdict: ListingVerdict;
  /** The listing's status when judged. Drafts and Expired listings are judged as if relisted today. */
  readonly listingStatus: ListingStatus;
  readonly price: MoneyAmount;
  readonly condition: MediaGrade | null;
  readonly sleeveCondition: SleeveGrade | null;
  /** Recommended price range (80%). null when it can't judge. */
  readonly recommendedLow: number | null;
  readonly recommendedHigh: number | null;
  readonly confidence: Confidence | null;
  /** The single price an approved reprice would set. Always inside the range. */
  readonly recommendedPrice: number | null;
  /** Per copy, after fees, postage, supplies and cost. null without a cost basis. */
  readonly netAtCurrent: number | null;
  readonly netAtRecommended: number | null;
  /** After fees, postage and supplies, before cost. */
  readonly proceedsAtCurrent: number;
  readonly costBasis: number | null;
  /** How much more the recommended price would bring in (underpriced only), else 0. */
  readonly moneyLeftOnTable: number;
  readonly daysListed: number | null;
  readonly staleAfterDays: number;
  readonly reasons: readonly JudgmentReason[];
  /** The evidence as it stood, frozen with the judgment. */
  readonly signals: MarketSignals | null;
  readonly ownSales: readonly { readonly price: number; readonly soldAt: string; readonly condition: MediaGrade | null }[];
  readonly outcome: JudgmentOutcome | null;
}

/** One row of the Listings screen. */
export interface ListingRow {
  readonly key: string;
  readonly listing: MarketListing;
  /** The inventory lot this listing draws on. null = needs cost. */
  readonly lotId: string | null;
  readonly matchReason: string | null;
  readonly costBasis: number | null;
  readonly firstSeenAt: string;
  readonly priceChangedAt: string | null;
  readonly judgment: ListingJudgment | null;
  /** Why it has no current judgment (e.g. the market data fetch failed). */
  readonly judgmentNote: string | null;
  readonly pendingProposalId: string | null;
}

export interface FeeCheck {
  readonly price: number;
  readonly currency: string;
  /** The marketplace's own figure, where it publishes one. */
  readonly marketplaceFee: number | null;
  /** The same fee from feeSchedules.ts. */
  readonly scheduleFee: number;
  readonly agrees: boolean | null;
  readonly note: string;
}

export interface ListingDetail {
  readonly row: ListingRow;
  readonly history: readonly ListingJudgment[];
  readonly ownSales: readonly OwnSale[];
  readonly feeChecks: readonly FeeCheck[];
}

export type ListingChangeKind = 'new' | 'price-changed' | 'now-sold' | 'now-expired' | 'status-changed' | 'gone';

export interface ListingChange {
  readonly kind: ListingChangeKind;
  readonly key: string;
  readonly title: string;
  readonly before: string | null;
  readonly after: string | null;
}

export interface ImportReport {
  readonly id: string;
  readonly marketplace: MarketplaceId;
  readonly at: string;
  readonly listings: number;
  readonly pages: number;
  readonly byStatus: Readonly<Partial<Record<ListingStatus, number>>>;
  readonly changes: readonly ListingChange[];
  readonly matched: number;
  readonly needsCost: number;
  readonly orders: {
    readonly seen: number;
    readonly newSales: number;
    readonly recordedToLots: number;
    readonly unmatched: number;
    readonly notes: readonly string[];
  };
}

/** demo = mock build; dry-run = MARKETPLACE_WRITES_ENABLED=false; live = writes are sent. */
export type WriteMode = 'demo' | 'dry-run' | 'live';

export interface MarketplaceStatus {
  readonly marketplace: MarketplaceId;
  readonly label: string;
  readonly configured: boolean;
  readonly note: string;
  readonly username: string | null;
  readonly writeMode: WriteMode;
  readonly staleAfterDays: number;
  readonly lastImport: ImportReport | null;
  readonly importing: boolean;
  readonly judging: { readonly done: number; readonly total: number } | null;
  readonly pendingProposals: number;
}

/** The listing fields a proposal changes or sets. Marketplace-agnostic. */
export interface ListingValues {
  readonly price: number;
  readonly currency: string;
  readonly condition: MediaGrade;
  readonly sleeveCondition: SleeveGrade | null;
  readonly comments: string;
  readonly allowOffers: boolean;
  readonly status: ListingStatus;
}

export interface ListingDraft {
  readonly marketplace: MarketplaceId;
  readonly lotId: string;
  readonly itemId: string;
  readonly condition: MediaGrade;
  readonly sleeveCondition: SleeveGrade | null;
  readonly price: number;
  readonly currency: string;
  readonly comments: string;
  readonly allowOffers: boolean;
  /** Draft unless you explicitly choose to publish. */
  readonly status: 'draft' | 'for-sale';
}

/** The exact HTTP request a write sends (or would send). Secrets redacted. */
export interface WriteRequest {
  readonly method: 'POST';
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface WriteResult {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly request: WriteRequest;
  readonly response: { readonly status: number; readonly body: unknown } | null;
  readonly error: string | null;
  /** For a create: the new listing's id. */
  readonly listingId: string | null;
}

export type ProposalKind = 'reprice' | 'create' | 'revert';
export type ProposalStatus = 'pending' | 'applied' | 'rejected' | 'failed' | 'superseded';

export interface ListingProposal {
  readonly id: string;
  readonly kind: ProposalKind;
  readonly marketplace: MarketplaceId;
  readonly createdAt: string;
  readonly status: ProposalStatus;
  readonly listingKey: string | null;
  readonly lotId: string | null;
  readonly title: string;
  readonly before: ListingValues | null;
  readonly after: ListingValues;
  readonly draft: ListingDraft | null;
  readonly netBefore: number | null;
  readonly netAfter: number | null;
  readonly verdictBefore: ListingVerdict | null;
  readonly verdictAfter: ListingVerdict | null;
  readonly judgmentId: string | null;
  /** For reverts: the audit entry being undone. */
  readonly revertOf: string | null;
  readonly decidedAt: string | null;
  readonly note: string | null;
  /** The last dry run of this proposal, if any. */
  readonly lastDryRun: WriteResult | null;
}

/** What approving one proposal did. */
export interface ApproveResult {
  readonly proposalId: string;
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly error: string | null;
  readonly writeId: string | null;
  readonly request: WriteRequest | null;
}

/** Append-only audit log entry. Dry runs are logged too, flagged. */
export interface MarketplaceWrite {
  readonly id: string;
  readonly at: string;
  readonly marketplace: MarketplaceId;
  readonly proposalId: string;
  readonly kind: ProposalKind;
  readonly listingKey: string | null;
  readonly title: string;
  readonly before: ListingValues | null;
  readonly after: ListingValues;
  readonly result: WriteResult;
}

/**
 * Persistence on SQLite, behind a tiny interface (SqlDb) so the same code runs
 * on Node's built-in SQLite (server/db.ts) and on SQLite compiled to
 * WebAssembly in the browser (server/browser/wasmDb.ts). No external database.
 *
 * Records are stored as JSON documents. The prediction audit trail is
 * protected by triggers, so even buggy application code cannot edit a logged
 * score, delete a prediction, or overwrite an outcome.
 */

import type {
  Drop, ImportReport, InventoryLot, JudgmentOutcome, ListingJudgment, ListingProposal, MarketListing, MarketplaceId, MarketplaceWrite,
  OwnSale, PollSummary, Prediction, PredictionOutcome, ScoredDrop, SourceEvent,
} from '../src/types';
import type { Snapshot } from './shopifyDiff';

/** The monitor's private bookkeeping for one source. */
export interface SourceState {
  lastPollAt: string | null;
  lastOkAt: string | null;
  nextPollAt: string | null;
  consecutiveBlocks: number;
  consecutiveErrors: number;
  lastError: string | null;
  autoDisabled: { at: string; reason: string } | null;
  robots: { checkedAt: string; allowed: boolean; rule: string | null; crawlDelaySec: number | null; note: string } | null;
  lastPoll: PollSummary | null;
  eventsFound: number;
}

/** A listing as FlipScore last saw it, plus how it reconciles to inventory. */
export interface StoredListing {
  key: string;
  listing: MarketListing;
  lotId: string | null;
  matchReason: string | null;
  firstSeen: string;
  lastSeen: string;
  /** Last time FlipScore saw (or made) a price change. */
  priceChangedAt: string | null;
}

export const listingKey = (marketplace: MarketplaceId, listingId: string) => `${marketplace}:${listingId}`;

export const EMPTY_SOURCE_STATE: SourceState = {
  lastPollAt: null, lastOkAt: null, nextPollAt: null, consecutiveBlocks: 0, consecutiveErrors: 0, lastError: null,
  autoDisabled: null, robots: null, lastPoll: null, eventsFound: 0,
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS drops (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS predictions (
  id TEXT PRIMARY KEY,
  drop_id TEXT,
  predicted_at TEXT NOT NULL,
  json TEXT NOT NULL,
  outcome_json TEXT
);
CREATE INDEX IF NOT EXISTS predictions_drop ON predictions(drop_id, predicted_at);

CREATE TRIGGER IF NOT EXISTS predictions_immutable
BEFORE UPDATE ON predictions
WHEN OLD.id IS NOT NEW.id OR OLD.drop_id IS NOT NEW.drop_id
  OR OLD.predicted_at IS NOT NEW.predicted_at OR OLD.json IS NOT NEW.json
BEGIN SELECT RAISE(ABORT, 'predictions are immutable'); END;

CREATE TRIGGER IF NOT EXISTS predictions_outcome_once
BEFORE UPDATE OF outcome_json ON predictions
WHEN OLD.outcome_json IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'outcome already recorded'); END;

CREATE TRIGGER IF NOT EXISTS predictions_no_delete
BEFORE DELETE ON predictions
BEGIN SELECT RAISE(ABORT, 'predictions cannot be deleted'); END;

CREATE TABLE IF NOT EXISTS lots (
  id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS score_errors (
  drop_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  at TEXT NOT NULL
);

-- Drop monitor -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS source_state (
  source_id TEXT PRIMARY KEY,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_snapshots (
  source_id TEXT PRIMARY KEY,
  taken_at TEXT NOT NULL,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_events (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  drop_id TEXT,
  detected_at TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS source_events_at ON source_events(detected_at DESC);
CREATE INDEX IF NOT EXISTS source_events_drop ON source_events(drop_id);

-- "<sourceId>:<variantId>" -> the drop the monitor made for that variant
CREATE TABLE IF NOT EXISTS drop_keys (
  key TEXT PRIMARY KEY,
  drop_id TEXT NOT NULL
);

-- Marketplace listings ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS market_listings (
  key TEXT PRIMARY KEY,
  marketplace TEXT NOT NULL,
  item_id TEXT NOT NULL,
  lot_id TEXT,
  match_reason TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  price_changed_at TEXT,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS market_listings_lot ON market_listings(lot_id);
CREATE INDEX IF NOT EXISTS market_listings_item ON market_listings(marketplace, item_id);

CREATE TABLE IF NOT EXISTS listing_imports (
  id TEXT PRIMARY KEY,
  marketplace TEXT NOT NULL,
  at TEXT NOT NULL,
  json TEXT NOT NULL
);

-- Judgments are an audit trail, like predictions.
CREATE TABLE IF NOT EXISTS listing_judgments (
  id TEXT PRIMARY KEY,
  listing_key TEXT NOT NULL,
  judged_at TEXT NOT NULL,
  json TEXT NOT NULL,
  outcome_json TEXT
);
CREATE INDEX IF NOT EXISTS listing_judgments_key ON listing_judgments(listing_key, judged_at);

CREATE TRIGGER IF NOT EXISTS listing_judgments_immutable
BEFORE UPDATE ON listing_judgments
WHEN OLD.id IS NOT NEW.id OR OLD.listing_key IS NOT NEW.listing_key
  OR OLD.judged_at IS NOT NEW.judged_at OR OLD.json IS NOT NEW.json
BEGIN SELECT RAISE(ABORT, 'judgments are immutable'); END;

CREATE TRIGGER IF NOT EXISTS listing_judgments_outcome_once
BEFORE UPDATE OF outcome_json ON listing_judgments
WHEN OLD.outcome_json IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'outcome already recorded'); END;

CREATE TRIGGER IF NOT EXISTS listing_judgments_no_delete
BEFORE DELETE ON listing_judgments
BEGIN SELECT RAISE(ABORT, 'judgments cannot be deleted'); END;

CREATE TABLE IF NOT EXISTS listing_proposals (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  json TEXT NOT NULL
);

-- Every approved write (and dry run). Append-only.
CREATE TABLE IF NOT EXISTS marketplace_writes (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS marketplace_writes_no_update
BEFORE UPDATE ON marketplace_writes
BEGIN SELECT RAISE(ABORT, 'the write log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS marketplace_writes_no_delete
BEFORE DELETE ON marketplace_writes
BEGIN SELECT RAISE(ABORT, 'the write log is append-only'); END;

-- Your own sales, from marketplace orders (read-only import).
CREATE TABLE IF NOT EXISTS own_sales (
  key TEXT PRIMARY KEY,
  marketplace TEXT NOT NULL,
  item_id TEXT NOT NULL,
  sold_at TEXT NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS own_sales_item ON own_sales(marketplace, item_id);

CREATE TABLE IF NOT EXISTS http_cache (
  key TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

-- Small key/value settings (e.g. the shared feed's sync cursor).
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- What the publisher last sent to the shared drops feed, per drop (a hash of it).
CREATE TABLE IF NOT EXISTS feed_published (
  drop_id TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  published_at TEXT NOT NULL
);
`;

export type SqlValue = string | number | bigint | null | Uint8Array;
export interface SqlStatement {
  run(...params: SqlValue[]): { changes: number | bigint };
  get(...params: SqlValue[]): Record<string, unknown> | undefined;
  all(...params: SqlValue[]): Record<string, unknown>[];
}
/** The subset of node:sqlite's DatabaseSync the store uses. */
export interface SqlDb {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
}

export class Store {
  readonly db: SqlDb;

  constructor(db: SqlDb) {
    this.db = db;
    this.db.exec(SCHEMA);
  }

  // --- ids ----------------------------------------------------------------
  newId(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  }

  // --- drops ----------------------------------------------------------------
  listDrops(): Drop[] {
    return this.db.prepare('SELECT json FROM drops ORDER BY created_at DESC').all().map((r) => JSON.parse(r.json as string) as Drop);
  }
  getDrop(id: string): Drop | null {
    const r = this.db.prepare('SELECT json FROM drops WHERE id = ?').get(id);
    return r ? (JSON.parse(r.json as string) as Drop) : null;
  }
  saveDrop(drop: Drop): void {
    this.db
      .prepare('INSERT INTO drops (id, json, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
      .run(drop.id, JSON.stringify(drop), new Date().toISOString());
  }

  // --- predictions ------------------------------------------------------------
  private rowToPrediction(r: Record<string, unknown>): Prediction {
    const base = JSON.parse(r.json as string) as Omit<Prediction, 'outcome'>;
    return { ...base, outcome: r.outcome_json ? (JSON.parse(r.outcome_json as string) as PredictionOutcome) : null };
  }
  listPredictions(): Prediction[] {
    return this.db
      .prepare('SELECT json, outcome_json FROM predictions ORDER BY predicted_at DESC')
      .all()
      .map((r) => this.rowToPrediction(r));
  }
  getPrediction(id: string): Prediction | null {
    const r = this.db.prepare('SELECT json, outcome_json FROM predictions WHERE id = ?').get(id);
    return r ? this.rowToPrediction(r) : null;
  }
  latestPredictionForDrop(dropId: string): Prediction | null {
    const r = this.db
      .prepare('SELECT json, outcome_json FROM predictions WHERE drop_id = ? ORDER BY predicted_at DESC LIMIT 1')
      .get(dropId);
    return r ? this.rowToPrediction(r) : null;
  }
  predictionsForDrop(dropId: string): Prediction[] {
    return this.db
      .prepare('SELECT json, outcome_json FROM predictions WHERE drop_id = ? ORDER BY predicted_at ASC, rowid ASC')
      .all(dropId)
      .map((r) => this.rowToPrediction(r));
  }
  insertPrediction(p: Omit<Prediction, 'outcome'>): Prediction {
    const doc: Record<string, unknown> = { ...p };
    delete doc.outcome;
    this.db
      .prepare('INSERT INTO predictions (id, drop_id, predicted_at, json, outcome_json) VALUES (?, ?, ?, ?, NULL)')
      .run(p.id, p.dropId, p.predictedAt, JSON.stringify(doc));
    return { ...p, outcome: null };
  }
  /** Throws if the outcome was already recorded (enforced by trigger). */
  appendOutcome(id: string, outcome: PredictionOutcome): Prediction | null {
    const res = this.db.prepare('UPDATE predictions SET outcome_json = ? WHERE id = ?').run(JSON.stringify(outcome), id);
    return res.changes ? this.getPrediction(id) : null;
  }

  // --- inventory lots ------------------------------------------------------------
  listLots(): InventoryLot[] {
    return this.db.prepare('SELECT json FROM lots ORDER BY created_at DESC').all().map((r) => JSON.parse(r.json as string) as InventoryLot);
  }
  getLot(id: string): InventoryLot | null {
    const r = this.db.prepare('SELECT json FROM lots WHERE id = ?').get(id);
    return r ? (JSON.parse(r.json as string) as InventoryLot) : null;
  }
  saveLot(lot: InventoryLot): void {
    this.db
      .prepare('INSERT INTO lots (id, json, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
      .run(lot.id, JSON.stringify(lot), new Date().toISOString());
  }
  deleteLot(id: string): boolean {
    return this.db.prepare('DELETE FROM lots WHERE id = ?').run(id).changes > 0;
  }

  // --- http cache ------------------------------------------------------------
  cacheGet(key: string, maxAgeMs: number): string | null {
    const r = this.db.prepare('SELECT body, fetched_at FROM http_cache WHERE key = ?').get(key);
    if (!r || Date.now() - (r.fetched_at as number) > maxAgeMs) return null;
    return r.body as string;
  }
  cachePut(key: string, body: string): void {
    this.db
      .prepare('INSERT INTO http_cache (key, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at')
      .run(key, body, Date.now());
  }

  // --- drop monitor ------------------------------------------------------------
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  getSourceState(id: string): SourceState {
    const r = this.db.prepare('SELECT json FROM source_state WHERE source_id = ?').get(id);
    return r ? { ...EMPTY_SOURCE_STATE, ...(JSON.parse(r.json as string) as Partial<SourceState>) } : { ...EMPTY_SOURCE_STATE };
  }
  saveSourceState(id: string, state: SourceState): void {
    this.db
      .prepare('INSERT INTO source_state (source_id, json) VALUES (?, ?) ON CONFLICT(source_id) DO UPDATE SET json = excluded.json')
      .run(id, JSON.stringify(state));
  }
  getSnapshot(id: string): Snapshot | null {
    const r = this.db.prepare('SELECT json FROM source_snapshots WHERE source_id = ?').get(id);
    return r ? (JSON.parse(r.json as string) as Snapshot) : null;
  }
  saveSnapshot(id: string, snap: Snapshot): void {
    this.db
      .prepare('INSERT INTO source_snapshots (source_id, taken_at, json) VALUES (?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET taken_at = excluded.taken_at, json = excluded.json')
      .run(id, snap.takenAt, JSON.stringify(snap));
  }
  insertSourceEvent(e: SourceEvent): void {
    this.db
      .prepare('INSERT INTO source_events (id, source_id, drop_id, detected_at, json) VALUES (?, ?, ?, ?, ?)')
      .run(e.id, e.sourceId, e.dropId, e.detectedAt, JSON.stringify(e));
  }
  listSourceEvents(q: { sourceId?: string; dropId?: string; limit?: number } = {}): SourceEvent[] {
    const where: string[] = [];
    const args: string[] = [];
    if (q.sourceId) (where.push('source_id = ?'), args.push(q.sourceId));
    if (q.dropId) (where.push('drop_id = ?'), args.push(q.dropId));
    const sql = `SELECT json FROM source_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY detected_at DESC, id DESC LIMIT ${Math.min(Math.max(1, q.limit ?? 200), 1000)}`;
    return this.db.prepare(sql).all(...args).map((r) => JSON.parse(r.json as string) as SourceEvent);
  }
  dropIdForKey(key: string): string | null {
    return (this.db.prepare('SELECT drop_id FROM drop_keys WHERE key = ?').get(key)?.drop_id as string | undefined) ?? null;
  }
  setDropKey(key: string, dropId: string): void {
    this.db.prepare('INSERT INTO drop_keys (key, drop_id) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET drop_id = excluded.drop_id').run(key, dropId);
  }

  // --- marketplace listings ------------------------------------------------------------
  private rowToListing(r: Record<string, unknown>): StoredListing {
    return {
      key: r.key as string,
      listing: JSON.parse(r.json as string) as MarketListing,
      lotId: (r.lot_id as string | null) ?? null,
      matchReason: (r.match_reason as string | null) ?? null,
      firstSeen: r.first_seen as string,
      lastSeen: r.last_seen as string,
      priceChangedAt: (r.price_changed_at as string | null) ?? null,
    };
  }
  listMarketListings(marketplace?: MarketplaceId): StoredListing[] {
    const rows = marketplace
      ? this.db.prepare('SELECT * FROM market_listings WHERE marketplace = ? ORDER BY first_seen DESC, key').all(marketplace)
      : this.db.prepare('SELECT * FROM market_listings ORDER BY first_seen DESC, key').all();
    return rows.map((r) => this.rowToListing(r));
  }
  getMarketListing(key: string): StoredListing | null {
    const r = this.db.prepare('SELECT * FROM market_listings WHERE key = ?').get(key);
    return r ? this.rowToListing(r) : null;
  }
  saveMarketListing(sl: StoredListing): void {
    this.db
      .prepare(`INSERT INTO market_listings (key, marketplace, item_id, lot_id, match_reason, first_seen, last_seen, price_changed_at, json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET item_id = excluded.item_id, lot_id = excluded.lot_id, match_reason = excluded.match_reason,
          last_seen = excluded.last_seen, price_changed_at = excluded.price_changed_at, json = excluded.json`)
      .run(sl.key, sl.listing.marketplace, sl.listing.item.itemId, sl.lotId, sl.matchReason, sl.firstSeen, sl.lastSeen, sl.priceChangedAt, JSON.stringify(sl.listing));
  }

  insertImport(r: ImportReport): void {
    this.db.prepare('INSERT INTO listing_imports (id, marketplace, at, json) VALUES (?, ?, ?, ?)').run(r.id, r.marketplace, r.at, JSON.stringify(r));
  }
  latestImport(marketplace: MarketplaceId): ImportReport | null {
    const r = this.db.prepare('SELECT json FROM listing_imports WHERE marketplace = ? ORDER BY at DESC, rowid DESC LIMIT 1').get(marketplace);
    return r ? (JSON.parse(r.json as string) as ImportReport) : null;
  }

  private rowToJudgment(r: Record<string, unknown>): ListingJudgment {
    const base = JSON.parse(r.json as string) as Omit<ListingJudgment, 'outcome'>;
    return { ...base, outcome: r.outcome_json ? (JSON.parse(r.outcome_json as string) as JudgmentOutcome) : null };
  }
  insertJudgment(j: Omit<ListingJudgment, 'outcome'>): ListingJudgment {
    const doc: Record<string, unknown> = { ...j };
    delete doc.outcome;
    this.db
      .prepare('INSERT INTO listing_judgments (id, listing_key, judged_at, json, outcome_json) VALUES (?, ?, ?, ?, NULL)')
      .run(j.id, j.listingKey, j.judgedAt, JSON.stringify(doc));
    return { ...j, outcome: null };
  }
  latestJudgment(key: string): ListingJudgment | null {
    const r = this.db.prepare('SELECT json, outcome_json FROM listing_judgments WHERE listing_key = ? ORDER BY judged_at DESC, rowid DESC LIMIT 1').get(key);
    return r ? this.rowToJudgment(r) : null;
  }
  listJudgments(q: { key?: string; limit?: number } = {}): ListingJudgment[] {
    const limit = Math.min(Math.max(1, q.limit ?? 5000), 20000);
    const rows = q.key
      ? this.db.prepare(`SELECT json, outcome_json FROM listing_judgments WHERE listing_key = ? ORDER BY judged_at DESC, rowid DESC LIMIT ${limit}`).all(q.key)
      : this.db.prepare(`SELECT json, outcome_json FROM listing_judgments ORDER BY judged_at DESC, rowid DESC LIMIT ${limit}`).all();
    return rows.map((r) => this.rowToJudgment(r));
  }
  /** Throws if the outcome was already recorded (enforced by trigger). */
  appendJudgmentOutcome(id: string, outcome: JudgmentOutcome): void {
    this.db.prepare('UPDATE listing_judgments SET outcome_json = ? WHERE id = ?').run(JSON.stringify(outcome), id);
  }

  saveProposal(p: ListingProposal): void {
    this.db
      .prepare('INSERT INTO listing_proposals (id, status, created_at, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, json = excluded.json')
      .run(p.id, p.status, p.createdAt, JSON.stringify(p));
  }
  getProposal(id: string): ListingProposal | null {
    const r = this.db.prepare('SELECT json FROM listing_proposals WHERE id = ?').get(id);
    return r ? (JSON.parse(r.json as string) as ListingProposal) : null;
  }
  listProposals(): ListingProposal[] {
    return this.db.prepare('SELECT json FROM listing_proposals ORDER BY created_at DESC, rowid DESC').all().map((r) => JSON.parse(r.json as string) as ListingProposal);
  }

  insertWrite(w: MarketplaceWrite): void {
    this.db.prepare('INSERT INTO marketplace_writes (id, at, proposal_id, json) VALUES (?, ?, ?, ?)').run(w.id, w.at, w.proposalId, JSON.stringify(w));
  }
  getWrite(id: string): MarketplaceWrite | null {
    const r = this.db.prepare('SELECT json FROM marketplace_writes WHERE id = ?').get(id);
    return r ? (JSON.parse(r.json as string) as MarketplaceWrite) : null;
  }
  listWrites(): MarketplaceWrite[] {
    return this.db.prepare('SELECT json FROM marketplace_writes ORDER BY at DESC, rowid DESC').all().map((r) => JSON.parse(r.json as string) as MarketplaceWrite);
  }

  hasOwnSale(key: string): boolean {
    return this.db.prepare('SELECT 1 FROM own_sales WHERE key = ?').get(key) !== undefined;
  }
  insertOwnSale(s: OwnSale): void {
    this.db.prepare('INSERT INTO own_sales (key, marketplace, item_id, sold_at, json) VALUES (?, ?, ?, ?, ?)').run(s.key, s.marketplace, s.itemId, s.soldAt, JSON.stringify(s));
  }
  listOwnSales(q: { marketplace?: MarketplaceId; itemId?: string } = {}): OwnSale[] {
    const rows = q.marketplace && q.itemId
      ? this.db.prepare('SELECT json FROM own_sales WHERE marketplace = ? AND item_id = ? ORDER BY sold_at DESC').all(q.marketplace, q.itemId)
      : this.db.prepare('SELECT json FROM own_sales ORDER BY sold_at DESC').all();
    return rows.map((r) => JSON.parse(r.json as string) as OwnSale);
  }

  setScoreError(dropId: string, reason: string | null): void {
    if (reason === null) this.db.prepare('DELETE FROM score_errors WHERE drop_id = ?').run(dropId);
    else
      this.db
        .prepare('INSERT INTO score_errors (drop_id, reason, at) VALUES (?, ?, ?) ON CONFLICT(drop_id) DO UPDATE SET reason = excluded.reason, at = excluded.at')
        .run(dropId, reason, new Date().toISOString());
  }

  scoreError(dropId: string): string | null {
    const r = this.db.prepare('SELECT reason FROM score_errors WHERE drop_id = ?').get(dropId);
    return (r?.reason as string | undefined) ?? null;
  }

  // --- settings and the shared feed ----------------------------------------------
  metaGet(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return (r?.value as string | undefined) ?? null;
  }
  metaSet(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }
  feedHash(dropId: string): string | null {
    const r = this.db.prepare('SELECT hash FROM feed_published WHERE drop_id = ?').get(dropId);
    return (r?.hash as string | undefined) ?? null;
  }
  markFeedPublished(dropId: string, hash: string, at: string): void {
    this.db
      .prepare('INSERT INTO feed_published (drop_id, hash, published_at) VALUES (?, ?, ?) ON CONFLICT(drop_id) DO UPDATE SET hash = excluded.hash, published_at = excluded.published_at')
      .run(dropId, hash, at);
  }
  feedPublishedCount(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM feed_published').get()?.n ?? 0);
  }

  scoredDrop(drop: Drop): ScoredDrop {
    const p = this.latestPredictionForDrop(drop.id);
    if (p) return { drop, score: p.score, unscoredReason: null };
    const err = this.db.prepare('SELECT reason FROM score_errors WHERE drop_id = ?').get(drop.id);
    return {
      drop,
      score: null,
      unscoredReason: (err?.reason as string | undefined) ?? 'Not scored yet. Link it to a Discogs album and rescore.',
    };
  }
}

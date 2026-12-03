/**
 * The drop monitor: polls enabled shopify_json sources from drop_sources.json,
 * diffs each poll against the last snapshot, logs events, and turns them into
 * drops (with source attribution) for the Drops screen.
 *
 * MONITOR AND ALERT ONLY. The only URLs this file ever requests are
 * `<origin>/robots.txt` and `<store>/products.json`. There is no cart,
 * checkout, login, queue or CAPTCHA code here, and there must never be.
 *
 * Politeness (see politeness.ts): robots.txt is checked before the feed and
 * re-read daily; poll_minutes is a floor plus jitter; one request at a time
 * per host; exponential backoff on 429/403; auto-disable after 3 blocks in a
 * row; every request carries a User-Agent with your contact address.
 */

import { parseSourceRegistry } from '../src/lib/sources';
import type { Drop, DropSource, FilterDecision, SourceEvent, SourceStatus } from '../src/types';
import type { ServerConfig } from './config';
import type { SourceState, Store } from './db';
import { NotFound, TooSoon } from './errors';
import type { FetchLike } from './httpClient';
import {
  HostQueue, MAX_CONSECUTIVE_BLOCKS, ROBOTS_TTL_MS, backoffMs, monitorUserAgent, nextPollAfterSuccess, parseRetryAfter, robotsToken,
} from './politeness';
import { parseRobots, robotsAllows } from './robots';
import { diffSnapshots, takeSnapshot, type DiffEvent } from './shopifyDiff';
import { FEED_PAGE_SIZE, parseProductsPage, type ShopifyProduct } from './shopifyFeed';
import { htmlToText, parsePressingSize, parseProductTitle, parsePurchaseLimit } from './storeParse';
import { ValidationError } from './validate';
import { feedPath, readVerifyReport } from './verifySources';
import { classifyProduct } from './vinylFilter';

export interface MonitorDeps {
  store: Store;
  config: ServerConfig;
  /** The current registry (re-read from disk by the caller when it changes). */
  registry: () => readonly DropSource[];
  fetchImpl: FetchLike;
  now?: () => Date;
  random?: () => number;
  /** Minimum gap between requests to one host. */
  hostGapMs?: number;
  /** Stop paginating after this many pages (250 products each). */
  maxPages?: number;
  /** Spread the first polls after startup over this window. */
  startupStaggerMs?: number;
  log?: (msg: string) => void;
}

const MIN = 60_000;
/** Keep at most this many filtered-out products per poll for the Sources page. */
const MAX_FILTER_LOG = 500;

export class DropMonitor {
  readonly queue: HostQueue;
  readonly userAgent: string | null;
  private readonly token: string;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly inFlight = new Set<string>();
  private readonly startedAt: number;
  private readonly stagger = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly d: MonitorDeps) {
    this.now = d.now ?? (() => new Date());
    this.random = d.random ?? Math.random;
    this.queue = new HostQueue(d.hostGapMs ?? 3_000, this.random);
    this.userAgent = monitorUserAgent(d.config);
    this.token = robotsToken(d.config);
    this.startedAt = this.now().getTime();
  }

  private log(msg: string) {
    (this.d.log ?? ((m: string) => console.log(m)))(`[monitor] ${msg}`);
  }

  // --- scheduling ----------------------------------------------------------------

  start(everyMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private pollable(src: DropSource, st: SourceState): boolean {
    return src.method === 'shopify_json' && src.enabled && !st.autoDisabled && this.userAgent !== null && src.pollMinutes !== null;
  }

  /** Earliest time the floor allows another poll. */
  private floorAt(src: DropSource, st: SourceState): number {
    return st.lastPollAt ? Date.parse(st.lastPollAt) + (src.pollMinutes ?? 60) * MIN : Number.NEGATIVE_INFINITY;
  }

  private dueAt(src: DropSource, st: SourceState): number {
    if (!this.stagger.has(src.id)) this.stagger.set(src.id, this.random() * (this.d.startupStaggerMs ?? 60_000));
    const scheduled = st.nextPollAt ? Date.parse(st.nextPollAt) : this.startedAt + this.stagger.get(src.id)!;
    return Math.max(this.floorAt(src, st), scheduled);
  }

  /** Poll every source that is due. Safe to call often. */
  async tick(): Promise<void> {
    const nowMs = this.now().getTime();
    const due = this.d.registry().filter((s) => {
      const st = this.d.store.getSourceState(s.id);
      return this.pollable(s, st) && !this.inFlight.has(s.id) && nowMs >= this.dueAt(s, st);
    });
    await Promise.all(due.map((s) => this.poll(s)));
  }

  private find(id: string): DropSource {
    const src = this.d.registry().find((s) => s.id === id);
    if (!src) throw new NotFound(`source ${id}`);
    return src;
  }

  /** "Poll now" from the UI. Still bound by the floor and any backoff. */
  async pollNow(id: string): Promise<void> {
    const src = this.find(id);
    if (src.method !== 'shopify_json') throw new ValidationError(`${src.name} is ${src.method.replace('_', '-')}: it is never fetched.`);
    if (!src.enabled) throw new ValidationError(`${src.name} is disabled. Read its terms, then set "enabled": true in drop_sources.json.`);
    if (!this.userAgent) throw new ValidationError('Set FLIPSCORE_CONTACT_EMAIL in .env first. The monitor identifies itself with it.');
    const st = this.d.store.getSourceState(id);
    if (st.autoDisabled) throw new ValidationError(`${src.name} was auto-disabled (${st.autoDisabled.reason}). Clear the block first.`);
    if (this.inFlight.has(id)) throw new TooSoon('A poll of this source is already running.');
    const nowMs = this.now().getTime();
    const floor = this.floorAt(src, st);
    if (nowMs < floor) {
      throw new TooSoon(`Too soon. ${src.name} is polled at most every ${src.pollMinutes} min; next allowed at ${new Date(floor).toISOString()}.`);
    }
    if ((st.consecutiveBlocks || st.consecutiveErrors) && st.nextPollAt && nowMs < Date.parse(st.nextPollAt)) {
      throw new TooSoon(`Backing off after "${st.lastError}" until ${st.nextPollAt}.`);
    }
    await this.poll(src);
  }

  /** Resume a source after an auto-disable, once you've checked the store. */
  clearBlock(id: string): void {
    this.find(id);
    const st = this.d.store.getSourceState(id);
    this.d.store.saveSourceState(id, { ...st, autoDisabled: null, consecutiveBlocks: 0, consecutiveErrors: 0, lastError: null, nextPollAt: null });
  }

  // --- one poll ----------------------------------------------------------------------

  private async poll(src: DropSource): Promise<void> {
    this.inFlight.add(src.id);
    try {
      await this.pollInner(src);
    } finally {
      this.inFlight.delete(src.id);
    }
  }

  private async get(url: string): Promise<{ status: number; body: string; retryAfter: number | null }> {
    return this.queue.run(new URL(url).host, async () => {
      const res = await this.d.fetchImpl(url, {
        headers: { 'User-Agent': this.userAgent!, Accept: 'application/json, text/plain;q=0.9' },
        redirect: 'follow',
        signal: AbortSignal.timeout(20_000),
      });
      const body = await res.text();
      return { status: res.status, body, retryAfter: parseRetryAfter(res.headers.get('retry-after'), Date.now()) };
    });
  }

  private async pollInner(src: DropSource): Promise<void> {
    const nowMs = this.now().getTime();
    const nowIso = new Date(nowMs).toISOString();
    let st: SourceState = { ...this.d.store.getSourceState(src.id), lastPollAt: nowIso };
    const origin = new URL(src.url).origin;
    try {
      // robots.txt first, at most daily.
      if (!st.robots || nowMs - Date.parse(st.robots.checkedAt) > ROBOTS_TTL_MS) {
        const r = await this.get(`${origin}/robots.txt`);
        if (r.status === 401 || r.status === 403 || r.status === 429) return this.blocked(src, st, r.status, r.retryAfter, 'robots.txt');
        if (r.status >= 500) throw new Error(`robots.txt returned HTTP ${r.status}; not polling until it can be read`);
        if (r.status === 200) {
          const v = robotsAllows(parseRobots(r.body), this.token, feedPath(src));
          st = { ...st, robots: { checkedAt: nowIso, allowed: v.allowed, rule: v.rule, crawlDelaySec: v.crawlDelaySec, note: v.rule ? `matched "${v.rule}"` : 'no rule covers the feed' } };
        } else {
          st = { ...st, robots: { checkedAt: nowIso, allowed: true, rule: null, crawlDelaySec: null, note: `no robots.txt (HTTP ${r.status})` } };
        }
        this.queue.setCrawlDelay(new URL(src.url).host, st.robots!.crawlDelaySec);
      }
      if (!st.robots!.allowed) {
        this.log(`${src.id}: robots.txt disallows the feed (${st.robots!.rule}). Not polling; rechecking in a day.`);
        this.d.store.saveSourceState(src.id, { ...st, lastError: null, nextPollAt: new Date(nowMs + ROBOTS_TTL_MS).toISOString() });
        return;
      }

      // The feed, page by page, one request at a time.
      const products = new Map<number, ShopifyProduct>();
      const maxPages = this.d.maxPages ?? 20;
      let pages = 0;
      let truncated = false;
      for (let page = 1; ; page++) {
        if (page > maxPages) {
          truncated = true;
          break;
        }
        const r = await this.get(`${origin}${feedPath(src, page)}`);
        if (r.status === 429 || r.status === 403) return this.blocked(src, st, r.status, r.retryAfter, `feed page ${page}`);
        if (r.status === 404) throw new Error('No product feed at /products.json (HTTP 404). Run npm run verify-sources.');
        if (r.status !== 200) throw new Error(`HTTP ${r.status} from the feed`);
        const list = parseProductsPage(r.body);
        pages++;
        for (const p of list) products.set(p.id, p);
        if (list.length < FEED_PAGE_SIZE) break;
      }
      this.applyPoll(src, st, [...products.values()], pages, truncated, nowIso);
    } catch (e) {
      this.errored(src, st, e);
    }
  }

  private applyPoll(src: DropSource, st: SourceState, products: ShopifyProduct[], pages: number, truncated: boolean, nowIso: string) {
    const { store } = this.d;
    const snap = takeSnapshot(products, nowIso);
    const prev = store.getSnapshot(src.id);
    const diffs = diffSnapshots(prev, snap);
    const byId = new Map(products.map((p) => [p.id, p]));
    const filteredOut: FilterDecision[] = [];
    let vinylProducts = 0;
    for (const p of products) {
      const v = classifyProduct(p);
      if (v.keep) vinylProducts++;
      else if (filteredOut.length < MAX_FILTER_LOG) filteredOut.push({ productId: p.id, title: p.title, productType: p.productType, reason: v.reason });
    }
    store.transaction(() => {
      store.saveSnapshot(src.id, snap);
      for (const e of diffs) {
        const dropId = this.applyEvent(src, e, byId.get(e.productId)!, nowIso);
        const event: SourceEvent = {
          id: store.newId('evt'), sourceId: src.id, sourceName: src.name, kind: e.kind, detectedAt: nowIso,
          productId: e.productId, variantId: e.variantId, productTitle: e.productTitle, variantTitle: e.variantTitle,
          url: `${src.url}/products/${e.handle}?variant=${e.variantId}`, price: e.price, previousPrice: e.previousPrice,
          available: e.available, dropId,
        };
        store.insertSourceEvent(event);
      }
      store.saveSourceState(src.id, {
        ...st,
        lastOkAt: nowIso,
        consecutiveBlocks: 0,
        consecutiveErrors: 0,
        lastError: null,
        nextPollAt: new Date(nextPollAfterSuccess(Date.parse(nowIso), src.pollMinutes!, this.random)).toISOString(),
        eventsFound: st.eventsFound + diffs.length,
        lastPoll: { at: nowIso, pages, products: products.length, vinylProducts, events: diffs.length, baseline: prev === null, truncated, filteredOut },
      });
    });
    const reasons = new Map<string, number>();
    for (const f of filteredOut) {
      const k = f.reason.replace(/\s*\(.*$|:.*$/, '');
      reasons.set(k, (reasons.get(k) ?? 0) + 1);
    }
    const why = [...reasons].map(([k, n]) => `${k} ${n}`).join(', ');
    this.log(
      `${src.id}: ${products.length} products over ${pages} page(s), ${vinylProducts} vinyl, ${filteredOut.length} filtered out${why ? ` (${why})` : ''}, ` +
        `${prev ? `${diffs.length} event(s)` : 'baseline saved'}${truncated ? ', TRUNCATED at the page cap' : ''}.`,
    );
  }

  /**
   * An event creates or updates the drop for that variant. New products,
   * new variants and restocks create a drop if there isn't one; price
   * changes and sell-outs only update an existing one.
   */
  private applyEvent(src: DropSource, e: DiffEvent, product: ShopifyProduct, nowIso: string): string | null {
    const { store } = this.d;
    const key = `${src.id}:${e.variantId}`;
    const existingId = store.dropIdForKey(key);
    const existing = existingId ? store.getDrop(existingId) : null;
    if (existing) {
      const patch: Partial<Drop> =
        e.kind === 'price_change' ? { retailPrice: e.price }
        : e.kind === 'sold_out' ? { status: 'sold-out' }
        : e.kind === 'back_in_stock' ? { status: 'live' }
        : {};
      store.saveDrop({ ...existing, ...patch });
      return existing.id;
    }
    if (e.kind === 'price_change' || e.kind === 'sold_out') return null;

    const t = parseProductTitle(product.title, product.vendor || null);
    const variantLabel = /^default title$/i.test(e.variantTitle)
      ? ''
      : e.variantTitle.replace(/\b(vinyl|LP)\b/gi, '').replace(/^[\s/·|-]+|[\s/·|-]+$/g, '').trim();
    const haystack = [product.title, e.variantTitle, htmlToText(product.bodyHtml), product.tags.join('. ')].join('\n');
    const artist = t.artist || product.vendor || src.name;
    const drop: Drop = {
      id: store.newId('drp'),
      release: {
        artist,
        title: t.title || product.title,
        label: product.vendor && product.vendor !== artist ? product.vendor : '',
        variant: [t.variant, variantLabel].filter(Boolean).join(' · '),
        pressingSize: parsePressingSize(haystack),
        releaseDate: (product.publishedAt ? new Date(product.publishedAt).toISOString() : nowIso).slice(0, 10),
        discogsReleaseId: null,
        discogsMasterId: null,
      },
      retailPrice: e.price,
      storeName: src.name,
      storeUrl: `${src.url}/products/${e.handle}?variant=${e.variantId}`,
      dropTime: nowIso,
      status: e.available ? 'live' : 'upcoming',
      purchaseLimit: parsePurchaseLimit(haystack),
      source: { sourceId: src.id, sourceName: src.name, via: 'monitor', firstEvent: e.kind, detectedAt: nowIso },
    };
    store.saveDrop(drop);
    store.setDropKey(key, drop.id);
    store.setScoreError(drop.id, 'Found by the drop monitor. Link it to its Discogs album to score it.');
    return drop.id;
  }

  private blocked(src: DropSource, st: SourceState, status: number, retryAfter: number | null, where: string): void {
    const nowMs = this.now().getTime();
    const n = st.consecutiveBlocks + 1;
    const reason = `HTTP ${status} on ${where}`;
    if (n >= MAX_CONSECUTIVE_BLOCKS) {
      this.log(`${src.id}: ${reason}, ${n} blocks in a row. AUTO-DISABLED until you clear it.`);
      this.d.store.saveSourceState(src.id, {
        ...st, consecutiveBlocks: n, lastError: reason, nextPollAt: null,
        autoDisabled: { at: new Date(nowMs).toISOString(), reason: `${n} blocks in a row (last: ${reason})` },
      });
      return;
    }
    const wait = backoffMs(src.pollMinutes!, n, retryAfter, this.random);
    this.log(`${src.id}: ${reason}. Backing off ${Math.round(wait / MIN)} min (block ${n} of ${MAX_CONSECUTIVE_BLOCKS}).`);
    this.d.store.saveSourceState(src.id, { ...st, consecutiveBlocks: n, lastError: reason, nextPollAt: new Date(nowMs + wait).toISOString() });
  }

  private errored(src: DropSource, st: SourceState, e: unknown): void {
    const nowMs = this.now().getTime();
    const n = st.consecutiveErrors + 1;
    const msg = e instanceof Error ? e.message : String(e);
    const wait = backoffMs(src.pollMinutes!, Math.min(n, 5), null, this.random);
    this.log(`${src.id}: ${msg}. Retrying in ${Math.round(wait / MIN)} min.`);
    this.d.store.saveSourceState(src.id, { ...st, consecutiveErrors: n, lastError: msg, nextPollAt: new Date(nowMs + wait).toISOString() });
  }

  // --- status for the UI ----------------------------------------------------------------

  statuses(): SourceStatus[] {
    const verify = readVerifyReport(this.d.config.verifyReportPath);
    return this.d.registry().map((src) => {
      const st = this.d.store.getSourceState(src.id);
      const [health, healthNote] = this.health(src, st);
      return {
        source: src, health, healthNote, lastPollAt: st.lastPollAt, lastOkAt: st.lastOkAt,
        nextPollAt: this.pollable(src, st) ? (st.nextPollAt ?? new Date(this.dueAt(src, st)).toISOString()) : null,
        consecutiveBlocks: st.consecutiveBlocks, eventsFound: st.eventsFound, lastPoll: st.lastPoll,
        verification: verify[src.id] ?? null,
      };
    });
  }

  private health(src: DropSource, st: SourceState): [SourceStatus['health'], string] {
    if (src.method !== 'shopify_json') {
      return ['manual', `${src.method === 'announcement_only' ? 'Announcement-only' : 'Manual'}: never fetched. Add leads by hand.`];
    }
    if (!src.enabled) {
      return ['disabled', 'Disabled in drop_sources.json. Read the store\'s terms, run npm run verify-sources, then set "enabled": true.'];
    }
    if (st.autoDisabled) return ['blocked', `Auto-disabled: ${st.autoDisabled.reason}. Check the store, then clear the block to resume.`];
    if (!this.userAgent) return ['paused', 'Set FLIPSCORE_CONTACT_EMAIL in .env (every request identifies itself with it), then restart.'];
    if (st.robots && !st.robots.allowed) return ['robots-disallowed', `robots.txt disallows the feed (${st.robots.rule}). Rechecked daily.`];
    if (st.consecutiveBlocks || st.consecutiveErrors) {
      return ['backing-off', `${st.lastError ?? 'Error'}. ${st.consecutiveBlocks ? `Block ${st.consecutiveBlocks} of ${MAX_CONSECUTIVE_BLOCKS} before auto-disable.` : ''}`.trim()];
    }
    if (st.lastOkAt && st.lastPoll) {
      const p = st.lastPoll;
      return ['ok', `${p.products} products, ${p.vinylProducts} vinyl${p.baseline ? '. Baseline saved: events start from the next poll' : ''}${p.truncated ? '. Truncated at the page cap' : ''}.`];
    }
    return ['waiting', 'Enabled. The first poll saves a baseline; events start from the second.'];
  }

  events(q: { sourceId?: string; dropId?: string; limit?: number }): SourceEvent[] {
    return this.d.store.listSourceEvents(q);
  }
}

/** For tests and the demo: a registry from an in-memory object. */
export const staticRegistry = (raw: unknown) => {
  const sources = parseSourceRegistry(raw);
  return () => sources;
};

/**
 * Publishes your drops to the shared feed (Supabase table public.feed_drops),
 * so the web version can show what your drop monitor finds.
 *
 * Runs only on your machine, next to the monitor: it holds the Supabase secret
 * key, which can write the feed. Every ~20 s it sends the drops whose content
 * changed since the last send (new drops, sell-outs, price changes, new scores,
 * outcomes). Nothing else leaves the machine: not your inventory, listings,
 * tokens or settings.
 */

import { createHash } from 'node:crypto';
import type { FetchLike } from '../httpClient';
import type { Store } from '../store';
import { feedRow } from './feed';

export interface FeedPublisherDeps {
  store: Store;
  /** https://<project>.supabase.co */
  url: string;
  secretKey: string;
  fetchImpl: FetchLike;
  intervalMs?: number;
  now?: () => Date;
  log?: (msg: string) => void;
}

export interface FeedPublisherStatus {
  lastSyncAt: string | null;
  lastError: string | null;
  /** Drops sent in the last sync. */
  lastSent: number;
  /** Drops the feed has (as far as this machine knows). */
  published: number;
}

const BATCH = 25;

export class FeedPublisher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<number> | null = null;
  private state: FeedPublisherStatus = { lastSyncAt: null, lastError: null, lastSent: 0, published: 0 };
  private readonly now: () => Date;

  constructor(private readonly d: FeedPublisherDeps) {
    this.now = d.now ?? (() => new Date());
    this.state.published = d.store.feedPublishedCount();
  }

  status(): FeedPublisherStatus {
    return { ...this.state };
  }

  start(): void {
    if (this.timer) return;
    const tick = () => void this.syncOnce().catch(() => undefined);
    setTimeout(tick, 5_000);
    this.timer = setInterval(tick, this.d.intervalMs ?? 20_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Send every drop whose published content changed. Returns how many were sent. */
  syncOnce(): Promise<number> {
    this.inFlight ??= this.sync().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async sync(): Promise<number> {
    const { store } = this.d;
    const nowIso = this.now().toISOString();
    const changed: { row: ReturnType<typeof feedRow>; hash: string }[] = [];
    for (const drop of store.listDrops()) {
      const row = feedRow(store, drop, nowIso);
      const hash = createHash('sha256').update(JSON.stringify(row.payload)).digest('hex');
      if (store.feedHash(drop.id) !== hash) changed.push({ row, hash });
    }
    try {
      for (let i = 0; i < changed.length; i += BATCH) {
        const batch = changed.slice(i, i + BATCH);
        await this.upsert(batch.map((c) => c.row));
        for (const c of batch) store.markFeedPublished(c.row.id, c.hash, nowIso);
      }
      this.state = { lastSyncAt: nowIso, lastError: null, lastSent: changed.length, published: store.feedPublishedCount() };
      if (changed.length) this.d.log?.(`[feed] published ${changed.length} drop(s) to the shared feed.`);
      return changed.length;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg !== this.state.lastError) this.d.log?.(`[feed] publish failed: ${msg}`);
      this.state = { ...this.state, lastSyncAt: nowIso, lastError: msg, published: store.feedPublishedCount() };
      throw e;
    }
  }

  private async upsert(rows: readonly unknown[]): Promise<void> {
    const res = await this.d.fetchImpl(`${this.d.url}/rest/v1/feed_drops?on_conflict=id`, {
      method: 'POST',
      headers: {
        apikey: this.d.secretKey,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(rows),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const hint = res.status === 404 || /feed_drops/.test(text) ? ' (has supabase/schema.sql been run in the Supabase SQL editor?)' : '';
      throw new Error(`Supabase HTTP ${res.status}: ${text.slice(0, 200)}${hint}`);
    }
  }
}

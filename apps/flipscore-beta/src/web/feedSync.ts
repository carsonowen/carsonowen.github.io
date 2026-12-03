/**
 * Keeps this browser's copy of the shared drops feed up to date.
 *
 * On start (and every minute, and whenever Supabase says the table changed) it
 * pulls rows changed since the last pull, oldest first, in pages, and hands them
 * to the worker, which stores them like any other drops. Ingesting is
 * idempotent, so each pull re-reads the last two minutes to cover rows that
 * committed out of order.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { FeedCursor } from '../../server/browser/protocol';
import type { FeedRow } from '../types';
import type { WorkerClient } from './workerClient';

const PAGE = 200;
const OVERLAP_MS = 2 * 60_000;
const POLL_MS = 60_000;

export interface FeedSyncStatus {
  /** Signed in, a member, and the last pull worked. */
  enabled: boolean;
  note: string;
  lastSyncAt: string | null;
  /** New or changed drops taken in since this page opened. */
  received: number;
}

export function startFeedSync(sb: SupabaseClient, client: WorkerClient, onStatus: (s: FeedSyncStatus) => void): () => void {
  let stopped = false;
  let running: Promise<void> | null = null;
  let again = false;
  let received = 0;
  let status: FeedSyncStatus = { enabled: false, note: 'Connecting to the shared feed…', lastSyncAt: null, received: 0 };

  const publish = (s: FeedSyncStatus) => {
    status = s;
    onStatus(s);
    void client.call({ kind: 'feed-status', status: { enabled: s.enabled, note: s.note } }).catch(() => undefined);
  };

  async function pullOnce(): Promise<void> {
    const saved = await client.call<FeedCursor | null>({ kind: 'feed-cursor' });
    let cur: FeedCursor | null = saved ? { updatedAt: new Date(Date.parse(saved.updatedAt) - OVERLAP_MS).toISOString(), id: '' } : null;
    let last: FeedCursor | null = saved;
    let pageCount = 0;
    for (;;) {
      let q = sb.from('feed_drops').select('id,updated_at,detected_at,payload').order('updated_at', { ascending: true }).order('id', { ascending: true }).limit(PAGE);
      if (cur) q = q.or(`updated_at.gt."${cur.updatedAt}",and(updated_at.eq."${cur.updatedAt}",id.gt."${cur.id}")`);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as FeedRow[];
      if (rows.length) {
        const tail = rows[rows.length - 1]!;
        cur = { updatedAt: tail.updated_at, id: tail.id };
        if (!last || tail.updated_at > last.updatedAt) last = cur;
        const r = await client.call<{ drops: number }>({ kind: 'ingest', rows, cursor: last });
        received += r.drops;
      }
      if (rows.length < PAGE || ++pageCount > 500) break;
    }
    const { data: me, error: meErr } = await sb.from('feed_members').select('email').limit(1);
    if (meErr) throw new Error(meErr.message);
    const at = new Date().toISOString();
    if (!me?.length) {
      publish({ enabled: false, note: "Signed in, but this account isn't on the feed's member list, so no drops come through. Ask whoever runs the feed to add you.", lastSyncAt: at, received });
    } else {
      publish({ enabled: true, note: `Receiving the shared drops feed. Last checked ${at.slice(11, 16)} UTC.`, lastSyncAt: at, received });
    }
  }

  function pull(): void {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = pullOnce()
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        const hint = /feed_drops|schema cache|does not exist/i.test(msg) ? ' The feed table isn\'t set up yet (supabase/schema.sql).' : '';
        publish({ ...status, enabled: false, note: `Couldn't reach the shared feed: ${msg}.${hint} Retrying every minute.` });
      })
      .finally(() => {
        running = null;
        if (again) {
          again = false;
          pull();
        }
      });
  }

  const channel = sb
    .channel('feed_drops')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'feed_drops' }, () => pull())
    .subscribe();
  const timer = setInterval(pull, POLL_MS);
  const onVisible = () => {
    if (document.visibilityState === 'visible') pull();
  };
  document.addEventListener('visibilitychange', onVisible);
  pull();

  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    void sb.removeChannel(channel);
  };
}

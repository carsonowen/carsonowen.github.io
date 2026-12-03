/**
 * Messages between the page and the web version's worker (server/browser/worker.ts).
 * Types only: imported by both sides.
 */

/** What the person sets on the Setup page. Kept in this browser only. */
export interface WebSettings {
  discogsToken: string | null;
  discogsUsername: string | null;
  /** Master kill switch for writes to Discogs. Off = approving is a dry run. */
  writesEnabled: boolean;
  staleDays: number | null;
}

export interface FeedCursor {
  updatedAt: string;
  id: string;
}

export type WorkerRequest =
  | { id: number; kind: 'init'; settings: WebSettings }
  | { id: number; kind: 'configure'; settings: WebSettings }
  | { id: number; kind: 'request'; method: string; path: string; body: unknown }
  | { id: number; kind: 'ingest'; rows: unknown[]; cursor: FeedCursor | null }
  | { id: number; kind: 'feed-cursor' }
  | { id: number; kind: 'feed-status'; status: { enabled: boolean; note: string } }
  | { id: number; kind: 'export' }
  | { id: number; kind: 'import'; bytes: ArrayBuffer };

export type WorkerResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

/** Distributive Omit: keeps each request kind's own fields. */
export type WorkerCall = WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;

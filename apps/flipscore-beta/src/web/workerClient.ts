/**
 * The page's side of the web version's worker (server/browser/worker.ts).
 * `fetch` looks like an HTTP API to LiveRepository, so the screens don't know
 * they're talking to a worker instead of the local server.
 */

import type { WorkerCall, WorkerResponse } from '../../server/browser/protocol';

export class WorkerClient {
  private readonly worker: Worker;
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private crashed: string | null = null;

  constructor() {
    this.worker = new Worker(new URL('../../server/browser/worker.ts', import.meta.url), { type: 'module', name: 'flipscore' });
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error));
    };
    this.worker.onerror = (e) => {
      this.crashed = e.message || 'FlipScore\'s background worker stopped.';
      for (const p of this.pending.values()) p.reject(new Error(this.crashed));
      this.pending.clear();
    };
  }

  call<T>(msg: WorkerCall, transfer: Transferable[] = []): Promise<T> {
    if (this.crashed) return Promise.reject(new Error(this.crashed));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  /** A fetch() for "./api/..." URLs, answered by the worker. */
  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const path = input.replace(/^\.?\/?api\//, '/api/');
    const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
    const r = await this.call<{ status: number; data: unknown }>({ kind: 'request', method: init.method ?? 'GET', path, body });
    return new Response(JSON.stringify(r.data), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  };
}

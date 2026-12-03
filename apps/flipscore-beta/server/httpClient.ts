/**
 * The one place outbound HTTP happens. Rate-limited per API, cached in SQLite,
 * and injectable (`fetchImpl`) so tests never touch the network.
 */

import type { Store } from './db';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`HTTP ${status} from ${new URL(url).host}${body ? `: ${body.slice(0, 200)}` : ''}`);
    this.name = 'HttpError';
  }
}

export interface RequestOptions {
  headers?: Record<string, string>;
  /** Cache successful responses for this long. 0 = don't cache. */
  ttlMs?: number;
  /** Defaults to the URL. Use when the URL embeds something volatile. */
  cacheKey?: string;
  method?: 'GET' | 'POST';
  body?: string;
}

export class RateLimitedClient {
  private chain: Promise<unknown> = Promise.resolve();
  private lastAt = 0;

  constructor(
    readonly name: string,
    private readonly store: Store,
    private readonly fetchImpl: FetchLike,
    /** Minimum spacing between requests to this API. */
    private minIntervalMs: number,
  ) {}

  setMinInterval(ms: number) {
    this.minIntervalMs = ms;
  }

  private async schedule<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const wait = this.lastAt + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastAt = Date.now();
      return task();
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  async text(url: string, opts: RequestOptions = {}): Promise<string> {
    const key = `${this.name}:${opts.cacheKey ?? url}`;
    if (opts.ttlMs) {
      const hit = this.store.cacheGet(key, opts.ttlMs);
      if (hit !== null) return hit;
    }
    const body = await this.schedule(() => this.fetchWithRetry(url, opts));
    if (opts.ttlMs) this.store.cachePut(key, body);
    return body;
  }

  async json<T>(url: string, opts: RequestOptions = {}): Promise<T> {
    return JSON.parse(await this.text(url, opts)) as T;
  }

  private async fetchWithRetry(url: string, opts: RequestOptions, attempt = 0): Promise<string> {
    const res = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429 && attempt < 2) {
      const retryAfter = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
      const waitMs = Math.min(30_000, Number.isFinite(retryAfter) ? retryAfter * 1000 : 5_000 * (attempt + 1));
      await new Promise((r) => setTimeout(r, waitMs));
      return this.fetchWithRetry(url, opts, attempt + 1);
    }
    const body = await res.text();
    if (!res.ok) throw new HttpError(res.status, url, body);
    return body;
  }
}

/**
 * The only door to api.discogs.com. Every Discogs request on the server, from
 * drop scoring to listing writes, goes through one DiscogsApi:
 *
 *  - Auth is a seam (DiscogsAuth). Today: your personal access token. Later:
 *    OAuth 1.0a for other users, which signs each request (hence method + url).
 *  - One shared RateQueue (~50/min, honours Discogs' rate-limit headers).
 *  - The User-Agent from .env on every request.
 *  - An allowlist of method + path. Anything else (DELETE, anything under
 *    orders except reading them, messages, cart) is refused before a request
 *    is made. That's what "no deleting listings, read-only orders" means in code.
 *  - GETs can be cached on disk (SQLite) per path.
 */

import type { Store } from '../../db';
import { HttpError, type FetchLike } from '../../httpClient';
import type { WriteRequest } from '../../../src/types';
import type { RateQueue } from '../rateQueue';

export const DISCOGS_API = 'https://api.discogs.com';

/** How requests prove who they are. OAuth 1.0a will implement this too. */
export interface DiscogsAuth {
  readonly kind: 'personal-token' | 'oauth1';
  headers(method: string, url: string): Record<string, string>;
  /** The same headers with every secret blanked, for logs and dry runs. */
  redacted(): Record<string, string>;
}

export class PersonalTokenAuth implements DiscogsAuth {
  readonly kind = 'personal-token' as const;
  constructor(private readonly token: string) {}
  headers(): Record<string, string> {
    return { Authorization: `Discogs token=${this.token}` };
  }
  redacted(): Record<string, string> {
    return { Authorization: 'Discogs token=[redacted]' };
  }
}

export class ForbiddenRequest extends Error {
  constructor(method: string, path: string) {
    super(`FlipScore never sends ${method} ${path} to Discogs. Only reads, plus creating and editing your own listings, are allowed.`);
    this.name = 'ForbiddenRequest';
  }
}

export class DiscogsNotConfigured extends Error {
  constructor(what: string) {
    super(what);
    this.name = 'DiscogsNotConfigured';
  }
}

/** Every request FlipScore may make. Paths are matched without the query string. */
const ALLOWED: readonly (readonly ['GET' | 'POST', RegExp])[] = [
  ['GET', /^\/releases\/\d+$/],
  ['GET', /^\/masters\/\d+$/],
  ['GET', /^\/masters\/\d+\/versions$/],
  ['GET', /^\/database\/search$/],
  ['GET', /^\/users\/[^/]+\/inventory$/],
  ['GET', /^\/marketplace\/listings\/\d+$/],
  ['GET', /^\/marketplace\/price_suggestions\/\d+$/],
  ['GET', /^\/marketplace\/stats\/\d+$/],
  ['GET', /^\/marketplace\/fee\/\d+(\.\d{1,2})?(\/[A-Z]{3})?$/],
  ['GET', /^\/marketplace\/orders$/],
  // Writes: create a listing, edit a listing. Nothing else.
  ['POST', /^\/marketplace\/listings$/],
  ['POST', /^\/marketplace\/listings\/\d+$/],
];

export function isAllowed(method: string, pathWithQuery: string): boolean {
  const path = pathWithQuery.split('?')[0]!;
  return ALLOWED.some(([m, re]) => m === method && re.test(path));
}

export interface DiscogsApiOptions {
  auth: DiscogsAuth | null;
  userAgent: string;
  fetchImpl: FetchLike;
  store: Store;
  queue: RateQueue;
}

export interface SendResult {
  status: number;
  body: unknown;
}

const parse = (text: string): unknown => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

export class DiscogsApi {
  constructor(private readonly o: DiscogsApiOptions) {}

  get authenticated(): boolean {
    return this.o.auth !== null;
  }

  get queue(): RateQueue {
    return this.o.queue;
  }

  private headers(method: string, url: string, json: boolean): Record<string, string> {
    return {
      'User-Agent': this.o.userAgent,
      Accept: 'application/json',
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...(this.o.auth?.headers(method, url) ?? {}),
    };
  }

  private check(method: string, path: string): void {
    if (!isAllowed(method, path)) throw new ForbiddenRequest(method, path.split('?')[0]!);
    if (!this.o.auth) throw new DiscogsNotConfigured('Discogs requires a personal access token. Add DISCOGS_TOKEN to .env and restart.');
  }

  /** One request through the queue. Retries only a 429 (which Discogs did not process). */
  private async request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    const url = `${DISCOGS_API}${path}`;
    for (let attempt = 0; ; attempt++) {
      const res = await this.o.queue.run(async () => {
        const r = await this.o.fetchImpl(url, {
          method,
          headers: this.headers(method, url, body !== undefined),
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'follow',
          signal: AbortSignal.timeout(20_000),
        });
        this.o.queue.observe(r.headers);
        return r;
      });
      if (res.status !== 429 || attempt >= 2) return res;
      const ra = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
      this.o.queue.tooMany(Number.isFinite(ra) ? ra : null);
      await res.text().catch(() => '');
    }
  }

  /** GET JSON. `ttlMs` > 0 caches the body on disk. */
  async get<T>(path: string, ttlMs = 0): Promise<T> {
    this.check('GET', path);
    const key = `discogs:${DISCOGS_API}${path}`;
    if (ttlMs > 0) {
      const hit = this.o.store.cacheGet(key, ttlMs);
      if (hit !== null) return JSON.parse(hit) as T;
    }
    const res = await this.request('GET', path);
    const text = await res.text();
    if (!res.ok) throw new HttpError(res.status, `${DISCOGS_API}${path}`, text);
    if (ttlMs > 0) this.o.store.cachePut(key, text);
    return JSON.parse(text) as T;
  }

  /** A write. Never retried except on 429; never cached. Errors come back as a status, not an exception. */
  async post(path: string, body: unknown): Promise<SendResult> {
    this.check('POST', path);
    const res = await this.request('POST', path, body);
    return { status: res.status, body: parse(await res.text()) };
  }

  /** The request a write would send, with secrets blanked. Used for dry runs and the audit log. */
  describe(path: string, body: unknown): WriteRequest {
    if (!isAllowed('POST', path)) throw new ForbiddenRequest('POST', path);
    return {
      method: 'POST',
      url: `${DISCOGS_API}${path}`,
      headers: {
        'User-Agent': this.o.userAgent,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(this.o.auth?.redacted() ?? { Authorization: '(no token configured)' }),
      },
      body,
    };
  }
}

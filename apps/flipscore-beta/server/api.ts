/**
 * JSON API over FlipService. A plain (req, res) handler, so it mounts in the
 * Vite dev server (one `npm run dev:live`) and in the standalone server alike.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadConfig, type ServerConfig } from './config';
import { Store } from './db';
import { DiscogsClient } from './discogs';
import { DiscogsApi, PersonalTokenAuth } from './marketplace/discogs/api';
import { DiscogsAdapter } from './marketplace/discogs/adapter';
import { MockAdapter } from './marketplace/mockAdapter';
import { RateQueue, type QueueClock } from './marketplace/rateQueue';
import { EbayClient } from './ebay';
import type { FetchLike } from './httpClient';
import { DropMonitor } from './monitor';
import { RegistryFile } from './registry';
import { FlipService } from './service';
import { createRouter } from './router';
import { StoreImporter } from './stores';
import { FeedPublisher } from './feed/publisher';
import type { DropSource } from '../src/types';
import * as v from './validate';

export interface CreateServiceOptions {
  fetchImpl?: FetchLike;
  now?: () => Date;
  random?: () => number;
  config?: Partial<ServerConfig>;
  /** Override drop_sources.json (tests). */
  registry?: () => readonly DropSource[];
  /** Start the drop monitor's timer. Only the real servers do. */
  startMonitor?: boolean;
  log?: (msg: string) => void;
  /** Clock for the Discogs rate-limit queue (tests). */
  queueClock?: QueueClock;
}

export function createService(env: Record<string, string | undefined>, opts: CreateServiceOptions = {}) {
  const config = { ...loadConfig(env), ...opts.config };
  const store = new Store(config.dbPath);
  const fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const file = new RegistryFile(config.sourcesPath);
  const registry = opts.registry ?? (() => file.get());
  const monitor = new DropMonitor({
    store, config, registry, fetchImpl, now: opts.now, random: opts.random, log: opts.log,
    hostGapMs: config.throttle ? 3_000 : 0,
    startupStaggerMs: config.throttle ? 60_000 : 0,
  });
  if (opts.startMonitor) monitor.start();
  // One Discogs door for the whole server: one queue (~50/min), one User-Agent, one cache.
  const discogsApi = new DiscogsApi({
    auth: config.discogsToken ? new PersonalTokenAuth(config.discogsToken) : null,
    userAgent: config.discogsUserAgent,
    fetchImpl,
    store,
    queue: new RateQueue({ minIntervalMs: config.throttle ? 1_200 : 0, clock: opts.queueClock }),
  });
  const mockMarket = config.marketplaceAdapter === 'mock';
  // The shared drops feed: publish what the monitor finds, for the web version.
  const publisher = config.feedPublish && config.supabaseUrl && config.supabaseSecretKey
    ? new FeedPublisher({ store, url: config.supabaseUrl, secretKey: config.supabaseSecretKey, fetchImpl, now: opts.now, log: opts.log ?? ((m) => console.log(m)) })
    : null;
  if (publisher && opts.startMonitor) publisher.start();
  const feedStatus = () => {
    if (!config.feedPublish) return { enabled: false, note: 'Not publishing. Set FEED_PUBLISH=true in .env to share your drops with the web version.' };
    if (!publisher) return { enabled: false, note: 'FEED_PUBLISH=true, but VITE_SUPABASE_URL or SUPABASE_SECRET_KEY is missing from .env.' };
    const st = publisher.status();
    if (st.lastError) return { enabled: false, note: `Publishing failed: ${st.lastError}` };
    return {
      enabled: true,
      note: st.lastSyncAt
        ? `Publishing: ${st.published} drop(s) in the shared feed, last checked ${st.lastSyncAt.slice(11, 19)} UTC.`
        : 'Publishing: first sync shortly after startup.',
    };
  };
  return new FlipService({
    feedStatus,
    store,
    config,
    discogs: new DiscogsClient(discogsApi),
    marketplace: mockMarket ? new MockAdapter(opts.now) : new DiscogsAdapter(discogsApi, config.discogsUsername, opts.now),
    marketplaceWriteMode: mockMarket ? 'demo' : undefined,
    log: opts.log ?? ((m) => console.log(m)),
    ebay: new EbayClient(config, store, fetchImpl),
    stores: new StoreImporter(config, store, fetchImpl),
    monitor,
    registry,
    registryError: opts.registry ? undefined : () => file.error,
    now: opts.now,
  });
}

export function createApiHandler(service: FlipService) {
  const router = createRouter(service);
  return async (req: IncomingMessage, res: ServerResponse, next?: () => void): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) {
      if (next) return next();
      return send(res, 404, { error: 'not found' });
    }
    let body: unknown;
    try {
      body = await readBody(req);
    } catch (e) {
      return send(res, 400, { error: e instanceof Error ? e.message : String(e) });
    }
    const r = await router(req.method ?? 'GET', `${url.pathname}${url.search}`, body);
    send(res, r.status, r.data);
  };
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.method === 'GET' || req.method === 'DELETE') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new v.ValidationError('request body too large');
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new v.ValidationError('body must be JSON');
  }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

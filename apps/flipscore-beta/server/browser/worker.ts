/**
 * The web version's "server": FlipService running in a Web Worker in your
 * browser, on SQLite compiled to WebAssembly, saved in the browser's private
 * file storage (OPFS). The page talks to it with the same API calls it makes
 * to the local server, so every screen works unchanged.
 *
 * What's different from the local server:
 *  - Your Discogs token comes from the Setup page (kept in this browser), not .env.
 *  - No drop monitor, eBay or store-page import (browsers can't do those).
 *    Drops arrive from the shared feed instead (see src/web/feedSync.ts).
 *
 * Nothing here reads build-time secrets: the bundle has none.
 */

import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import type { FeedRow } from '../../src/types';
import type { ServerConfig } from '../config';
import { DiscogsClient } from '../discogs';
import { EbayClient } from '../ebay';
import { ingestFeed } from '../feed/feed';
import { DiscogsApi, PersonalTokenAuth } from '../marketplace/discogs/api';
import { DiscogsAdapter } from '../marketplace/discogs/adapter';
import { RateQueue } from '../marketplace/rateQueue';
import type { DropMonitor } from '../monitor';
import { createRouter, type Router } from '../router';
import { FlipService } from '../service';
import { Store } from '../store';
import type { StoreImporter } from '../stores';
import { ValidationError } from '../validate';
import { wasmSqlDb } from './wasmDb';
import type { WebSettings, WorkerRequest, WorkerResponse } from './protocol';

const DB_FILE = '/flipscore.db';
const USER_AGENT = 'FlipScoreBeta/0.2 (web; personal vinyl resale tool)';

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
type PoolUtil = Awaited<ReturnType<Sqlite3['installOpfsSAHPoolVfs']>>;

let sqlite3: Sqlite3;
let pool: PoolUtil | null = null;
let rawDb: InstanceType<Sqlite3['oo1']['DB']>;
let store: Store;
let router: Router;
let settings: WebSettings;
let storage: { persistent: boolean; note: string } = { persistent: false, note: '' };
let feed = { enabled: false, note: 'Not connected to the shared feed yet.' };

const notInWeb = (what: string) => async () => {
  throw new ValidationError(`${what} isn't available in the web version. Use FlipScore on the computer that runs the drop monitor for that.`);
};

/** The monitor's surface, for a runtime that has no monitor. Drops come from the feed. */
const noMonitor = {
  userAgent: null,
  statuses: () => [],
  events: () => [],
  pollNow: notInWeb('Polling a store'),
  clearBlock: () => {
    throw new ValidationError("The web version doesn't poll stores, so there's nothing to clear.");
  },
} as unknown as DropMonitor;

const noStoreImport = {
  importUrl: async () => {
    throw new ValidationError("Browsers can't read store pages, so the web version can't import from a link. Enter the drop's details by hand.");
  },
} as unknown as StoreImporter;

function config(s: WebSettings): ServerConfig {
  return {
    discogsToken: s.discogsToken?.trim() || null,
    userAgent: USER_AGENT,
    ebayClientId: null,
    ebayClientSecret: null,
    ebayMarketplace: 'EBAY_US',
    ebayInsightsEnabled: false,
    dbPath: `opfs:${DB_FILE}`,
    allowPrivateUrls: false,
    throttle: true,
    contactEmail: null,
    sourcesPath: '',
    verifyReportPath: null,
    discogsUsername: s.discogsUsername?.trim() || null,
    discogsUserAgent: USER_AGENT,
    marketplaceWritesEnabled: s.writesEnabled === true,
    listingStaleDays: s.staleDays && s.staleDays > 0 ? s.staleDays : 60,
    marketplaceAdapter: 'discogs',
    supabaseUrl: null,
    supabaseSecretKey: null,
    feedPublish: false,
  };
}

/** (Re)build the service on the open store with the current settings. */
function build(): void {
  const cfg = config(settings);
  const fetchImpl = (input: string, init?: RequestInit) => fetch(input, init);
  // One Discogs door, as on the server: one queue (~50/min), one cache. Browsers can't
  // read Discogs' rate-limit headers, so the queue relies on its fixed spacing and 429 back-off.
  const api = new DiscogsApi({
    auth: cfg.discogsToken ? new PersonalTokenAuth(cfg.discogsToken) : null,
    userAgent: cfg.discogsUserAgent,
    fetchImpl,
    store,
    queue: new RateQueue({ minIntervalMs: 1_200 }),
  });
  const service = new FlipService({
    store,
    config: cfg,
    discogs: new DiscogsClient(api),
    ebay: new EbayClient(cfg, store, fetchImpl),
    stores: noStoreImport,
    monitor: noMonitor,
    registry: () => [],
    marketplace: new DiscogsAdapter(api, cfg.discogsUsername),
    runtime: 'browser',
    feedStatus: () => feed,
    log: (m) => console.log(m),
  });
  router = createRouter(service, (m, e) => console.error(m, e));
}

async function openDb(): Promise<void> {
  sqlite3 ??= await sqlite3InitModule();
  if (!pool) {
    try {
      pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'flipscore' });
    } catch (e) {
      pool = null;
      const msg = e instanceof Error ? e.message : String(e);
      storage = {
        persistent: false,
        note: /access handle|NoModificationAllowed|locked/i.test(msg)
          ? 'FlipScore is open in another tab, so this tab can\'t save. Close the other tab and reload.'
          : `This browser can't save FlipScore's data (${msg}). Anything you do here is lost when you close the tab.`,
      };
    }
  }
  if (pool) {
    rawDb = new pool.OpfsSAHPoolDb(DB_FILE);
    storage = { persistent: true, note: 'Saved in this browser.' };
  } else {
    rawDb = new sqlite3.oo1.DB(':memory:');
  }
  store = new Store(wasmSqlDb(rawDb));
}

async function handle(msg: WorkerRequest): Promise<unknown> {
  switch (msg.kind) {
    case 'init':
      settings = msg.settings;
      await openDb();
      build();
      return { storage };
    case 'configure':
      settings = msg.settings;
      build();
      return null;
    case 'request':
      return router(msg.method, msg.path, msg.body);
    case 'ingest': {
      const report = ingestFeed(store, msg.rows as FeedRow[]);
      if (msg.cursor) store.metaSet('feed.cursor', JSON.stringify(msg.cursor));
      return report;
    }
    case 'feed-cursor': {
      const v = store.metaGet('feed.cursor');
      return v ? JSON.parse(v) : null;
    }
    case 'feed-status':
      feed = msg.status;
      return null;
    case 'export':
      return sqlite3.capi.sqlite3_js_db_export(rawDb);
    case 'import': {
      const bytes = new Uint8Array(msg.bytes);
      if (new TextDecoder().decode(bytes.subarray(0, 15)) !== 'SQLite format 3') throw new ValidationError("That file isn't a FlipScore backup (not an SQLite database).");
      if (!pool) throw new ValidationError(`Can't restore here: ${storage.note}`);
      // Rollback-journal mode: a backup made from the local server may be in WAL mode,
      // which browser storage doesn't support.
      bytes[18] = 1;
      bytes[19] = 1;
      rawDb.close();
      await pool.importDb(DB_FILE, bytes);
      await openDb();
      build();
      return { drops: store.listDrops().length, lots: store.listLots().length };
    }
  }
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  handle(msg).then(
    (result) => {
      const res: WorkerResponse = { id: msg.id, ok: true, result };
      (self as unknown as Worker).postMessage(res);
    },
    (err: unknown) => {
      const res: WorkerResponse = { id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) };
      (self as unknown as Worker).postMessage(res);
    },
  );
};

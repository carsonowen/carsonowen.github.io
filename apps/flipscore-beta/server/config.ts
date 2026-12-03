/**
 * Server configuration from environment variables (see .env.example).
 * Secrets live only here, on the server. They are never sent to the browser.
 */

export interface ServerConfig {
  /** Discogs personal access token. Optional: without it, search and price suggestions are unavailable. */
  discogsToken: string | null;
  /** Discogs requires a descriptive User-Agent identifying the app. */
  userAgent: string;
  ebayClientId: string | null;
  ebayClientSecret: string | null;
  ebayMarketplace: string;
  /** Only set true if eBay has granted your app Marketplace Insights (sold data) access. */
  ebayInsightsEnabled: boolean;
  /** SQLite file. ':memory:' for tests. */
  dbPath: string;
  /** Allow importing drop pages from private/loopback addresses (tests only). */
  allowPrivateUrls: boolean;
  /** Space out requests to respect API rate limits. Off only in tests. */
  throttle: boolean;
  /** Put in the drop monitor's User-Agent. The monitor won't poll without one. */
  contactEmail: string | null;
  /** The source registry. Re-read when it changes, so enabling a source needs no restart. */
  sourcesPath: string;
  /** Where `npm run verify-sources` writes its report (null = nowhere). */
  verifyReportPath: string | null;
  /** Your Discogs username: whose inventory and orders to read. */
  discogsUsername: string | null;
  /** Sent on every Discogs request. Discogs asks for a unique, descriptive one. */
  discogsUserAgent: string;
  /** Master kill switch for marketplace writes. Off = approving only dry-runs. */
  marketplaceWritesEnabled: boolean;
  /** A listing older than this with no price change is stale. */
  listingStaleDays: number;
  /** 'mock' serves fixture listings from the server (try the flow without a token). */
  marketplaceAdapter: 'discogs' | 'mock';
  /** The shared drops feed's Supabase project (https://<project>.supabase.co). Public. */
  supabaseUrl: string | null;
  /** SECRET. Lets this machine write the feed and manage its members. Server only. */
  supabaseSecretKey: string | null;
  /** Publish your drops to the shared feed (needs supabaseUrl and supabaseSecretKey). */
  feedPublish: boolean;
}

export function loadConfig(env: Record<string, string | undefined>): ServerConfig {
  const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
  const dbPath = blank(env.FLIPSCORE_DB) ?? 'data/flipscore.db';
  return {
    discogsToken: blank(env.DISCOGS_TOKEN),
    userAgent: blank(env.FLIPSCORE_USER_AGENT) ?? 'FlipScoreBeta/0.2 (personal vinyl resale tool)',
    ebayClientId: blank(env.EBAY_CLIENT_ID),
    ebayClientSecret: blank(env.EBAY_CLIENT_SECRET),
    ebayMarketplace: blank(env.EBAY_MARKETPLACE) ?? 'EBAY_US',
    ebayInsightsEnabled: env.EBAY_INSIGHTS_ENABLED === 'true',
    dbPath,
    allowPrivateUrls: env.FLIPSCORE_ALLOW_PRIVATE_URLS === 'true',
    throttle: true,
    contactEmail: email(env.FLIPSCORE_CONTACT_EMAIL),
    sourcesPath: blank(env.FLIPSCORE_SOURCES) ?? 'drop_sources.json',
    verifyReportPath: dbPath === ':memory:' ? null : `${dbPath.replace(/[^/\\]*$/, '') || './'}source-verify.json`, // next to the database
    discogsUsername: blank(env.DISCOGS_USERNAME),
    discogsUserAgent: blank(env.DISCOGS_USER_AGENT) ?? blank(env.FLIPSCORE_USER_AGENT) ?? 'FlipScoreBeta/0.2 (personal vinyl resale tool)',
    marketplaceWritesEnabled: env.MARKETPLACE_WRITES_ENABLED === 'true',
    listingStaleDays: positiveInt(env.LISTING_STALE_DAYS) ?? 60,
    marketplaceAdapter: env.FLIPSCORE_MARKETPLACE === 'mock' ? 'mock' : 'discogs',
    supabaseUrl: blank(env.VITE_SUPABASE_URL)?.replace(/\/+$/, '') ?? null,
    supabaseSecretKey: blank(env.SUPABASE_SECRET_KEY),
    feedPublish: env.FEED_PUBLISH === 'true',
  };
}

function email(v: string | undefined): string | null {
  const s = v?.trim();
  return s && /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/.test(s) ? s : null;
}

function positiveInt(v: string | undefined): number | null {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isInteger(n) && n > 0 && n < 10_000 ? n : null;
}

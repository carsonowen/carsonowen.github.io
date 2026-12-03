/**
 * Pre-flight check for shopify_json sources (`npm run verify-sources`).
 *
 * Per source: robots.txt first, then — only if robots.txt allows it — ONE
 * request to /products.json?limit=1. Reports reachability, whether it's
 * Shopify, and what robots.txt says about the feed. It never enables
 * anything: that stays a manual edit to drop_sources.json after you've read
 * the store's terms.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DropSource, SourceVerification } from '../src/types';
import type { FetchLike } from './httpClient';
import { parseRobots, robotsAllows } from './robots';
import { NotAShopifyFeed, parseProductsPage } from './shopifyFeed';

export interface VerifyDeps {
  fetchImpl: FetchLike;
  userAgent: string;
  robotsToken: string;
  now?: () => Date;
}

export interface VerifyRow extends SourceVerification {
  readonly id: string;
  readonly enabled: boolean;
  readonly robotsRule: string | null;
  readonly finalUrl: string | null;
}

/** The feed path the monitor will request; robots.txt is checked against exactly this. */
export const feedPath = (source: DropSource, page = 1, limit = 250) =>
  `${new URL(source.url).pathname.replace(/\/+$/, '')}/products.json?limit=${limit}&page=${page}`;

const SHOPIFY_HEADERS = ['x-shopid', 'x-shopify-stage', 'x-sorting-hat-shopid', 'x-shardid'];

export async function verifySource(source: DropSource, d: VerifyDeps): Promise<VerifyRow> {
  const origin = new URL(source.url).origin;
  const headers = { 'User-Agent': d.userAgent, Accept: 'application/json, text/plain;q=0.9' };
  const get = (url: string) => d.fetchImpl(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
  const row = (over: Partial<VerifyRow>): VerifyRow => ({
    id: source.id, enabled: source.enabled, checkedAt: (d.now?.() ?? new Date()).toISOString(), reachable: false, httpStatus: null,
    shopify: 'unknown', robots: 'error', robotsRule: null, finalUrl: null, note: '', ...over,
  });

  // 1. robots.txt
  let robotsRes: Response;
  try {
    robotsRes = await get(`${origin}/robots.txt`);
  } catch (e) {
    return row({ note: `Unreachable: ${e instanceof Error ? e.message : String(e)}` });
  }
  const robotsBody = await robotsRes.text();
  let robots: VerifyRow['robots'];
  let robotsRule: string | null = null;
  if (robotsRes.status === 200) {
    const v = robotsAllows(parseRobots(robotsBody), d.robotsToken, feedPath(source));
    robots = v.allowed ? 'allowed' : 'disallowed';
    robotsRule = v.rule;
  } else if (robotsRes.status >= 400 && robotsRes.status < 500 && ![401, 403, 429].includes(robotsRes.status)) {
    robots = 'no-robots';
  } else {
    // 401/403/429 = refusing us; 5xx = unknown. Either way, don't touch the feed.
    return row({ reachable: true, robots: 'error', note: `robots.txt returned HTTP ${robotsRes.status}; feed not requested.` });
  }
  if (robots === 'disallowed') {
    return row({ reachable: true, robots, robotsRule, note: `robots.txt disallows the feed (${robotsRule}); feed not requested. Don't enable.` });
  }

  // 2. One feed request.
  let res: Response;
  try {
    res = await get(`${origin}${feedPath(source, 1, 1)}`);
  } catch (e) {
    return row({ robots, robotsRule, note: `Feed request failed: ${e instanceof Error ? e.message : String(e)}` });
  }
  const body = await res.text();
  const finalUrl = res.url || null;
  const notes: string[] = [];
  if (finalUrl && new URL(finalUrl).host !== new URL(source.url).host) notes.push(`redirects to ${new URL(finalUrl).host}: consider updating the url`);
  let shopify: VerifyRow['shopify'] = 'unknown';
  if (res.status === 200) {
    try {
      const products = parseProductsPage(body);
      shopify = 'yes';
      notes.unshift(products.length ? `feed OK (e.g. "${products[0]!.title.slice(0, 40)}")` : 'feed OK but empty');
    } catch (e) {
      shopify = 'no';
      notes.unshift(e instanceof NotAShopifyFeed ? e.message.replace(/ Run npm run verify-sources\.$/, '') : 'unreadable response');
    }
  } else if (res.status === 429 || res.status === 403) {
    notes.unshift(`HTTP ${res.status}: the store is refusing automated requests. Don't enable.`);
  } else {
    notes.unshift(`HTTP ${res.status} from the feed`);
  }
  if (shopify !== 'yes' && SHOPIFY_HEADERS.some((h) => res.headers.has(h))) {
    shopify = 'yes';
    notes.push('Shopify headers present');
  }
  return row({ reachable: true, httpStatus: res.status, shopify, robots, robotsRule, finalUrl, note: notes.join('; ') });
}

// --- the report file the Sources page reads ------------------------------------

export function readVerifyReport(path: string | null): Record<string, SourceVerification> {
  if (!path || !existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, SourceVerification>;
  } catch {
    return {};
  }
}

export function writeVerifyReport(path: string, rows: readonly VerifyRow[]): void {
  const report = readVerifyReport(path);
  for (const r of rows) {
    report[r.id] = { checkedAt: r.checkedAt, reachable: r.reachable, httpStatus: r.httpStatus, shopify: r.shopify, robots: r.robots, note: r.note };
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
}

/** A plain-text table for the terminal. */
export function formatTable(rows: readonly VerifyRow[]): string {
  const cols: [string, (r: VerifyRow) => string][] = [
    ['source', (r) => r.id],
    ['enabled', (r) => (r.enabled ? 'yes' : 'no')],
    ['reachable', (r) => (r.reachable ? 'yes' : 'NO')],
    ['http', (r) => (r.httpStatus === null ? '-' : String(r.httpStatus))],
    ['shopify', (r) => r.shopify],
    ['robots /products.json', (r) => (r.robots === 'disallowed' ? `DISALLOWED${r.robotsRule ? ` (${r.robotsRule})` : ''}` : r.robots)],
    ['note', (r) => r.note],
  ];
  const cells = rows.map((r) => cols.map(([, f]) => f(r)));
  const widths = cols.map(([h], i) => Math.min(i === cols.length - 1 ? 90 : 40, Math.max(h.length, ...cells.map((c) => c[i]!.length))));
  const line = (vals: string[]) => vals.map((v, i) => (v.length > widths[i]! ? `${v.slice(0, widths[i]! - 1)}…` : v.padEnd(widths[i]!))).join('  ');
  return [line(cols.map(([h]) => h)), widths.map((w) => '-'.repeat(w)).join('  '), ...cells.map(line)].join('\n');
}

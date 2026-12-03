/**
 * npm run verify-sources [-- <source-id> ...]
 *
 * Checks every shopify_json source in drop_sources.json (or just the ids you
 * name): robots.txt, then at most one /products.json?limit=1 request each,
 * one source at a time. Prints a table and saves it for the Sources page.
 * Never changes drop_sources.json.
 */

import { existsSync, readFileSync } from 'node:fs';
import { parseSourceRegistry } from '../src/lib/sources';
import { loadConfig } from './config';
import { monitorUserAgent, robotsToken } from './politeness';
import { formatTable, verifySource, writeVerifyReport, type VerifyRow } from './verifySources';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig(process.env);
const ua = monitorUserAgent(config);
if (!ua) {
  console.error('Set FLIPSCORE_CONTACT_EMAIL in .env first. Every request identifies this tool and how to reach you.');
  process.exit(1);
}

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const sources = parseSourceRegistry(JSON.parse(readFileSync(config.sourcesPath, 'utf8')))
  .filter((s) => s.method === 'shopify_json')
  .filter((s) => !only.length || only.includes(s.id));
if (!sources.length) {
  console.error(only.length ? `No shopify_json source with id ${only.join(', ')}.` : 'No shopify_json sources in the registry.');
  process.exit(1);
}

console.log(`Checking ${sources.length} source(s), one at a time, as:\n  ${ua}\n`);
const rows: VerifyRow[] = [];
for (const [i, s] of sources.entries()) {
  process.stdout.write(`  [${i + 1}/${sources.length}] ${s.id}…`);
  const row = await verifySource(s, { fetchImpl: (u, init) => fetch(u, init), userAgent: ua, robotsToken: robotsToken(config) });
  rows.push(row);
  process.stdout.write(` ${row.reachable ? (row.shopify === 'yes' ? 'ok' : row.shopify) : 'unreachable'}\n`);
  if (i < sources.length - 1) await new Promise((r) => setTimeout(r, 1500));
}

console.log(`\n${formatTable(rows)}\n`);
if (config.verifyReportPath) {
  writeVerifyReport(config.verifyReportPath, rows);
  console.log(`Saved to ${config.verifyReportPath} (shown on the Sources page).`);
}
console.log('Nothing was enabled. To enable a source: read its terms of service, then set "enabled": true for it in drop_sources.json.');

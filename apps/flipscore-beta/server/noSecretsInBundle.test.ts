/**
 * The Discogs token (and every other server secret) must never reach the
 * browser. Build the client in every mode with sentinel secrets in the
 * environment, then grep everything the build wrote.
 *
 * The web version (pages) runs the service in a Web Worker, so its bundle does
 * contain server code, by design: but no secrets. Its Discogs token is typed in
 * by the person using it, at runtime, in their own browser.
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { build } from 'vite';

const ROOT = resolve(__dirname, '..');
const SENTINELS = {
  DISCOGS_TOKEN: 'tok-SENTINEL-never-in-bundle-7c1e',
  EBAY_CLIENT_SECRET: 'ebay-SENTINEL-never-in-bundle-4b2d',
  DISCOGS_USERNAME: 'user-SENTINEL-never-in-bundle-9a0f',
  SUPABASE_SECRET_KEY: 'sb_secret_SENTINEL-never-in-bundle-31c7',
  FLIPSCORE_CONTACT_EMAIL: 'sentinel-never-in-bundle@example.com',
};

/** Also check the real secrets, if there's a local .env with them. (Never printed.) */
function localSecrets(): string[] {
  const p = join(ROOT, '.env');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split(/\r?\n/)
    .map((l) => /^\s*(DISCOGS_TOKEN|EBAY_CLIENT_SECRET|SUPABASE_SECRET_KEY)\s*=\s*(.+?)\s*$/.exec(l)?.[2] ?? '')
    .filter((v) => v.length >= 8);
}

/** Your store list's URLs, if this copy has drop_sources.json (it's private). */
function privateSourceUrls(): string[] {
  const p = join(ROOT, 'drop_sources.json');
  if (!existsSync(p)) return [];
  const reg = JSON.parse(readFileSync(p, 'utf8')) as { sources?: { url?: string }[] };
  return (reg.sources ?? []).map((s) => s.url ?? '').filter((u) => u.length > 8);
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const out = mkdtempSync(join(tmpdir(), 'flipscore-bundle-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('client bundle', () => {
  it.each(['live', 'mock', 'pages'])('the %s build contains no server secrets', async (mode) => {
    const saved = Object.fromEntries(Object.keys(SENTINELS).map((k) => [k, process.env[k]]));
    Object.assign(process.env, SENTINELS);
    const outDir = join(out, mode);
    try {
      await build({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), mode, logLevel: 'silent', build: { outDir, emptyOutDir: true } });
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    const written = files(outDir);
    expect(written.some((f) => f.endsWith('.js'))).toBe(true);
    const all = written.filter((f) => !f.endsWith('.wasm')).map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const secret of [...Object.values(SENTINELS), ...localSecrets()]) {
      expect(all.includes(secret), 'a server secret is in the client bundle').toBe(false);
    }
    if (mode === 'pages') {
      // The web version builds its own Discogs header from the token typed into Setup, and
      // carries the in-browser engine (a separate worker file).
      expect(written.some((f) => /worker-[\w-]+\.js$/.test(f))).toBe(true);
      // It's public, so it must not carry your private store list (the demo build shows it).
      for (const url of privateSourceUrls()) expect(all.includes(url), `drop_sources.json entry in the web build: ${url}`).toBe(false);
      expect(all).not.toContain('ALL FABRICATED');
    } else {
      // No browser code builds a Discogs auth header.
      expect(all).not.toMatch(/Discogs token=(?!\[redacted\])/);
    }
  }, 120_000);

  it('no browser code imports the server (types only; the web worker is loaded by URL)', () => {
    const src = files(join(ROOT, 'src')).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));
    const offenders = src.filter((f) => /^import (?!type\b)[^\n]*from ['"](\.\.\/)+server\//m.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it("the web version's worker never reads build-time environment", () => {
    const browserDir = join(ROOT, 'server', 'browser');
    for (const f of files(browserDir).filter((x) => /\.ts$/.test(x) && !/test/i.test(x))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/process\.env|import\.meta\.env|loadConfig/);
    }
  });
});

import { readFileSync, utimesSync, writeFileSync, mkdtempSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createApiHandler, createService } from './api';
import { TooSoon } from './errors';
import type { FetchLike } from './httpClient';
import { staticRegistry } from './monitor';
import { JITTER_FRACTION, backoffMs, nextPollAfterSuccess, parseRetryAfter } from './politeness';
import { RegistryFile } from './registry';
import { ValidationError } from './validate';
import { formatTable, verifySource } from './verifySources';
import { parseSourceRegistry } from '../src/lib/sources';

// ---------------------------------------------------------------------------
// A fake store on the internet, serving the fixture feeds. Records every
// request and how many were in flight per host at once.
// ---------------------------------------------------------------------------

const fixture = (name: string) => readFileSync(new URL(`./fixtures/shopify/${name}`, import.meta.url), 'utf8');
const POLL1 = fixture('poll-1.json');
const POLL2 = fixture('poll-2.json');
const MIN = 60_000;

interface Reply { status: number; body?: string; headers?: Record<string, string> }

function fakeInternet() {
  const calls: { url: string; ua: string }[] = [];
  const state = {
    robots: { status: 404, body: 'not found' } as Reply,
    feed: (_page: number): Reply => ({ status: 200, body: POLL1 }),
    inflight: new Map<string, number>(),
    maxInflight: 0,
    latencyMs: 0,
  };
  const impl: FetchLike = async (url, init) => {
    const ua = (init?.headers as Record<string, string>)['User-Agent'] ?? '';
    calls.push({ url, ua });
    const host = new URL(url).host;
    const n = (state.inflight.get(host) ?? 0) + 1;
    state.inflight.set(host, n);
    state.maxInflight = Math.max(state.maxInflight, n);
    try {
      if (state.latencyMs) await new Promise((r) => setTimeout(r, state.latencyMs));
      const reply = url.endsWith('/robots.txt') ? state.robots : state.feed(Number(/page=(\d+)/.exec(url)?.[1] ?? 1));
      return new Response(reply.body ?? '', { status: reply.status, headers: reply.headers });
    } finally {
      state.inflight.set(host, (state.inflight.get(host) ?? 1) - 1);
    }
  };
  return { impl, calls, state };
}

const REGISTRY = {
  sources: [
    { id: 'saltmarsh', name: 'Saltmarsh Music', url: 'https://saltmarsh.example', method: 'shopify_json', poll_minutes: 15, enabled: true },
    { id: 'saltmarsh-eu', name: 'Saltmarsh EU', url: 'https://saltmarsh.example/eu', method: 'shopify_json', poll_minutes: 15, enabled: false },
    { id: 'off', name: 'Disabled Store', url: 'https://off.example', method: 'shopify_json', poll_minutes: 30, enabled: false },
    { id: 'bigbox', name: 'Big Box', url: 'https://www.bigbox.example', method: 'announcement_only', poll_minutes: null, enabled: true },
    { id: 'roundup', name: 'Press round-ups', url: 'https://press.example/roundups', method: 'manual', poll_minutes: null, enabled: false },
  ],
};

function setup(opts: { registry?: unknown; email?: string | null } = {}) {
  const net = fakeInternet();
  let t = Date.parse('2026-12-02T12:00:00.000Z');
  const logs: string[] = [];
  const env: Record<string, string> = { FLIPSCORE_DB: ':memory:' };
  if (opts.email !== null) env.FLIPSCORE_CONTACT_EMAIL = opts.email ?? 'me@example.com';
  const service = createService(env, {
    fetchImpl: net.impl,
    now: () => new Date(t),
    random: () => 0.5,
    registry: staticRegistry(opts.registry ?? REGISTRY),
    config: { throttle: false, allowPrivateUrls: false },
    log: (m) => logs.push(m),
  });
  const status = (id: string) => service.listSources().find((s) => s.source.id === id)!;
  return {
    service, net, logs, status,
    advance: (ms: number) => { t += ms; },
    now: () => t,
    tick: () => service.monitor.tick(),
  };
}

// With random() = 0.5 the jitter is 10%: a 15-minute floor schedules the next poll at 16.5 minutes.
const NEXT = 16.5 * MIN;

// ---------------------------------------------------------------------------

describe('what the monitor will and will not fetch', () => {
  it('never fetches disabled, announcement-only or manual sources', async () => {
    const { service, net, advance, tick } = setup({ registry: { sources: REGISTRY.sources.slice(2) } });
    for (let i = 0; i < 10; i++) {
      await tick();
      advance(60 * MIN);
    }
    expect(net.calls).toEqual([]);
    await expect(service.pollSourceNow('bigbox')).rejects.toThrow(/never fetched/);
    await expect(service.pollSourceNow('roundup')).rejects.toBeInstanceOf(ValidationError);
    await expect(service.pollSourceNow('off')).rejects.toThrow(/disabled/);
    expect(net.calls).toEqual([]);
  });

  it('does not poll at all without a contact email', async () => {
    const { net, status, tick } = setup({ email: null });
    await tick();
    expect(net.calls).toEqual([]);
    expect(status('saltmarsh').health).toBe('paused');
  });

  it('identifies itself honestly in every request', async () => {
    const { net, tick } = setup();
    await tick();
    expect(net.calls.length).toBeGreaterThan(0);
    for (const c of net.calls) {
      expect(c.ua).toMatch(/^FlipScoreBeta\/0\.2 \(drop monitor; alerts only, never purchases; contact: me@example\.com\)$/);
    }
  });

  it('only ever requests robots.txt and the product feed', async () => {
    const { net, advance, tick } = setup();
    await tick();
    net.state.feed = () => ({ status: 200, body: POLL2 });
    advance(NEXT);
    await tick();
    expect(net.calls.length).toBe(3);
    for (const c of net.calls) {
      expect(c.url).toMatch(/^https:\/\/saltmarsh\.example\/(robots\.txt|products\.json\?limit=250&page=\d+)$/);
      expect(c.url).not.toMatch(/cart|checkout|account|login|queue|captcha/i);
    }
  });

  it('refuses store-page imports from announcement-only hosts without fetching', async () => {
    const { service, net } = setup();
    await expect(service.importDrop('https://bigbox.example/p/some-exclusive-lp')).rejects.toThrow(/announcement-only/);
    expect(net.calls).toEqual([]);
  });
});

describe('events flow into drops', () => {
  it('saves a baseline first, then turns changes into events and attributed drops', async () => {
    const { service, net, advance, tick, status } = setup();
    await tick();
    expect(service.listSourceEvents({})).toEqual([]);
    expect(service.listDrops()).toEqual([]);
    expect(status('saltmarsh')).toMatchObject({ health: 'ok', eventsFound: 0, lastPoll: { baseline: true, products: 13, vinylProducts: 6 } });

    net.state.feed = () => ({ status: 200, body: POLL2 });
    advance(NEXT);
    await tick();
    const events = service.listSourceEvents({ sourceId: 'saltmarsh' });
    expect(events.map((e) => e.kind).sort()).toEqual(['back_in_stock', 'new_product', 'new_variant', 'price_change', 'sold_out']);
    expect(status('saltmarsh').eventsFound).toBe(5);

    // New product, new variant and restock create drops; price change / sell-out of a baseline product don't.
    const drops = service.listDrops();
    expect(drops).toHaveLength(3);
    for (const sd of drops) {
      expect(sd.drop.source).toMatchObject({ sourceId: 'saltmarsh', sourceName: 'Saltmarsh Music', via: 'monitor' });
      expect(sd.score).toBeNull();
      expect(sd.unscoredReason).toMatch(/drop monitor/);
    }
    const oxblood = drops.find((d) => d.drop.release.title === 'Rust & Thunder')!.drop;
    expect(oxblood).toMatchObject({
      storeName: 'Saltmarsh Music', storeUrl: 'https://saltmarsh.example/products/rust-thunder-oxblood?variant=9151',
      retailPrice: 34.98, status: 'live',
      purchaseLimit: { max: 4, scope: 'household', source: 'parsed' },
      release: { artist: 'Ironwood Kings', variant: 'Oxblood', pressingSize: 1500 },
      source: { firstEvent: 'new_product' },
    });
    const gold = drops.find((d) => d.drop.source?.firstEvent === 'new_variant')!.drop;
    expect(gold.release).toMatchObject({ artist: 'Odessa Kline Trio', title: 'Night Ferry', variant: 'Gold' });
    const restock = drops.find((d) => d.drop.source?.firstEvent === 'back_in_stock')!.drop;
    expect(restock.release).toMatchObject({ title: 'Static Bloom', variant: '', pressingSize: 500 });

    // Events point at the drops they made.
    expect(events.filter((e) => e.dropId).map((e) => e.kind).sort()).toEqual(['back_in_stock', 'new_product', 'new_variant']);
    expect(service.listSourceEvents({ dropId: oxblood.id })).toHaveLength(1);
  });

  it('updates the drop it made on later price changes and sell-outs', async () => {
    const { service, net, advance, tick } = setup();
    await tick();
    net.state.feed = () => ({ status: 200, body: POLL2 });
    advance(NEXT);
    await tick();
    const poll3 = JSON.parse(POLL2) as { products: { id: number; variants: { price: string; available: boolean }[] }[] };
    const p = poll3.products.find((x) => x.id === 7015)!;
    p.variants[0]!.price = '36.98';
    p.variants[0]!.available = false;
    net.state.feed = () => ({ status: 200, body: JSON.stringify(poll3) });
    advance(NEXT);
    await tick();
    const drop = service.listDrops().find((d) => d.drop.release.title === 'Rust & Thunder')!.drop;
    expect(drop).toMatchObject({ retailPrice: 36.98, status: 'sold-out' });
    expect(service.listSourceEvents({ dropId: drop.id }).map((e) => e.kind).sort()).toEqual(['new_product', 'price_change', 'sold_out']);
    expect(service.listDrops()).toHaveLength(3);
  });

  it('logs what the vinyl filter dropped, with reasons, for tuning', async () => {
    const { logs, status, tick } = setup();
    await tick();
    const filtered = status('saltmarsh').lastPoll!.filteredOut;
    expect(filtered.map((f) => f.productId).sort()).toEqual([7003, 7004, 7005, 7006, 7009, 7013, 7014]);
    expect(filtered.find((f) => f.productId === 7004)).toMatchObject({ title: 'Saint Marrow - Bone Orchard CD', reason: 'other format: CD' });
    expect(logs.join('\n')).toMatch(/saltmarsh: 13 products over 1 page\(s\), 6 vinyl, 7 filtered out \(.*other format 1.*\), baseline saved/);
  });

  it('attributes hand-entered leads to their source', async () => {
    const { service } = setup();
    const lead = await service.createDrop({
      release: { artist: 'Ruth Calloway', title: 'Velvet Ledger', label: '', variant: 'Big Box exclusive', pressingSize: null, releaseDate: '2026-12-10', discogsReleaseId: null, discogsMasterId: null },
      retailPrice: 29.99, storeName: 'Big Box', storeUrl: '', dropTime: '2026-12-10T14:00:00.000Z', status: 'upcoming', purchaseLimit: null,
      leadSourceId: 'bigbox',
    });
    expect(lead.drop.source).toMatchObject({ sourceId: 'bigbox', sourceName: 'Big Box', via: 'lead', firstEvent: null });
    await expect(service.createDrop({ ...lead.drop, leadSourceId: 'nope' })).rejects.toThrow(/unknown source/);
  });
});

describe('politeness', () => {
  it('treats poll_minutes as a floor, with jitter only ever adding time', async () => {
    const { service, net, advance, tick, status } = setup();
    await tick();
    const after1 = net.calls.length;
    expect(status('saltmarsh').nextPollAt).toBe(new Date(Date.parse('2026-12-02T12:00:00.000Z') + NEXT).toISOString());
    advance(14 * MIN);
    await tick();
    await expect(service.pollSourceNow('saltmarsh')).rejects.toBeInstanceOf(TooSoon);
    advance(2 * MIN); // 16 min: past the floor, not past the jittered schedule
    await tick();
    expect(net.calls.length).toBe(after1);
    advance(0.5 * MIN);
    await tick();
    expect(net.calls.length).toBe(after1 + 1); // robots.txt is cached for a day: just the feed
  });

  it('computes jitter and backoff within bounds', () => {
    const floor = 15 * MIN;
    expect(nextPollAfterSuccess(0, 15, () => 0)).toBe(floor);
    expect(nextPollAfterSuccess(0, 15, () => 0.999)).toBeLessThanOrEqual(floor * (1 + JITTER_FRACTION));
    expect(backoffMs(15, 1, null, () => 0)).toBe(2 * floor);
    expect(backoffMs(15, 2, null, () => 0)).toBe(4 * floor);
    expect(backoffMs(15, 1, 7200, () => 0)).toBe(7200_000);
    expect(backoffMs(15, 10, null, () => 0)).toBe(24 * 60 * MIN);
    expect(parseRetryAfter('120', 0)).toBe(120);
    expect(parseRetryAfter('Wed, 02 Dec 2026 12:10:00 GMT', Date.parse('2026-12-02T12:00:00Z'))).toBe(600);
    expect(parseRetryAfter('soon', 0)).toBeNull();
  });

  it('backs off exponentially on 429/403 and auto-disables after three blocks in a row', async () => {
    const { service, net, advance, tick, status, logs } = setup();
    net.state.feed = () => ({ status: 429 });
    await tick();
    expect(status('saltmarsh')).toMatchObject({ health: 'backing-off', consecutiveBlocks: 1 });
    // Block 1: 15 × 2 × 1.1 = 33 minutes.
    advance(32 * MIN);
    await tick();
    expect(status('saltmarsh').consecutiveBlocks).toBe(1);
    advance(1 * MIN);
    await tick();
    expect(status('saltmarsh').consecutiveBlocks).toBe(2);
    net.state.feed = () => ({ status: 403 });
    advance(66 * MIN); // block 2: 15 × 4 × 1.1
    await tick();
    expect(status('saltmarsh')).toMatchObject({ health: 'blocked', consecutiveBlocks: 3, nextPollAt: null });
    expect(logs.join('\n')).toMatch(/AUTO-DISABLED/);

    const before = net.calls.length;
    for (let i = 0; i < 5; i++) {
      advance(24 * 60 * MIN);
      await tick();
    }
    expect(net.calls.length).toBe(before);
    await expect(service.pollSourceNow('saltmarsh')).rejects.toThrow(/auto-disabled/);

    // Clearing the block is a deliberate act; then it polls again.
    net.state.feed = () => ({ status: 200, body: POLL1 });
    expect(service.clearSourceBlock('saltmarsh').health).toBe('waiting');
    await tick();
    expect(status('saltmarsh').health).toBe('ok');
  });

  it('waits out a Retry-After longer than the backoff', async () => {
    const { net, tick, status, now } = setup();
    net.state.feed = () => ({ status: 429, headers: { 'Retry-After': '7200' } });
    await tick();
    expect(Date.parse(status('saltmarsh').nextPollAt!) - now()).toBeGreaterThanOrEqual(7200_000);
  });

  it('counts a 403 on robots.txt as a block and never requests the feed', async () => {
    const { net, tick, status } = setup();
    net.state.robots = { status: 403 };
    await tick();
    expect(net.calls.map((c) => c.url)).toEqual(['https://saltmarsh.example/robots.txt']);
    expect(status('saltmarsh')).toMatchObject({ health: 'backing-off', consecutiveBlocks: 1 });
  });

  it('stops when robots.txt disallows the feed, and rechecks only daily', async () => {
    const { net, advance, tick, status } = setup();
    net.state.robots = { status: 200, body: 'User-agent: *\nDisallow: /products.json' };
    await tick();
    expect(net.calls.map((c) => c.url)).toEqual(['https://saltmarsh.example/robots.txt']);
    expect(status('saltmarsh')).toMatchObject({ health: 'robots-disallowed' });
    advance(23 * 60 * MIN);
    await tick();
    expect(net.calls).toHaveLength(1);
  });

  it('sends one request at a time per host, even across sources and pages', async () => {
    const big = JSON.parse(POLL1) as { products: { id: number }[] };
    const page1 = { products: Array.from({ length: 250 }, (_, i) => ({ ...big.products[i % big.products.length]!, id: 100_000 + i })) };
    const registry = { sources: REGISTRY.sources.map((s) => (s.id === 'saltmarsh-eu' ? { ...s, enabled: true } : s)) };
    const { net, tick, service, status } = setup({ registry });
    net.state.latencyMs = 5;
    net.state.feed = (page) => ({ status: 200, body: page === 1 ? JSON.stringify(page1) : POLL1 });
    await tick(); // both sources are due at once, on the same host
    expect(net.state.maxInflight).toBe(1);
    expect(service.monitor.queue.maxConcurrentSeen).toBe(1);
    expect(net.calls.filter((c) => c.url.includes('page=2'))).toHaveLength(2);
    expect(net.calls.filter((c) => c.url.includes('page=3'))).toHaveLength(0);
    expect(net.calls.some((c) => c.url.startsWith('https://saltmarsh.example/eu/products.json'))).toBe(true);
    expect(status('saltmarsh').lastPoll).toMatchObject({ pages: 2, products: 263 });
  });

  it('backs off on server errors and bot-challenge pages without auto-disabling', async () => {
    const { net, advance, tick, status } = setup();
    net.state.feed = () => ({ status: 200, body: '<html><title>Just a moment…</title></html>' });
    await tick();
    expect(status('saltmarsh').healthNote).toMatch(/bot challenge/);
    net.state.feed = () => ({ status: 503 });
    for (let i = 0; i < 6; i++) {
      advance(24 * 60 * MIN);
      await tick();
    }
    expect(status('saltmarsh')).toMatchObject({ health: 'backing-off', consecutiveBlocks: 0 });
  });
});

describe('API', () => {
  async function call(handler: ReturnType<typeof createApiHandler>, method: string, url: string) {
    const req = Readable.from([]) as unknown as IncomingMessage;
    Object.assign(req, { method, url, headers: {} });
    let status = 0;
    let text = '';
    const res = {
      statusCode: 200,
      setHeader() {},
      end(chunk: string) {
        status = (this as { statusCode: number }).statusCode;
        text = chunk;
      },
    } as unknown as ServerResponse;
    await handler(req, res);
    return { status, data: JSON.parse(text) as unknown };
  }

  it('lists sources, polls, and answers 429 inside the floor', async () => {
    const { service } = setup();
    const api = createApiHandler(service);
    const list = await call(api, 'GET', '/api/sources');
    expect((list.data as { source: { id: string } }[]).map((s) => s.source.id)).toContain('saltmarsh');
    expect((await call(api, 'POST', '/api/sources/saltmarsh/poll')).status).toBe(200);
    const again = await call(api, 'POST', '/api/sources/saltmarsh/poll');
    expect(again.status).toBe(429);
    expect((again.data as { error: string }).error).toMatch(/Too soon/);
    expect((await call(api, 'POST', '/api/sources/bigbox/poll')).status).toBe(400);
    expect((await call(api, 'GET', '/api/sources/events?source=saltmarsh')).data).toEqual([]);
    expect((await call(api, 'GET', '/api/status')).data).toMatchObject({ monitor: { enabled: true } });
  });
});

describe('verify-sources', () => {
  const [src] = parseSourceRegistry({ sources: [REGISTRY.sources[0]] });
  const deps = (net: ReturnType<typeof fakeInternet>) => ({
    fetchImpl: net.impl, userAgent: 'FlipScoreBeta/0.2 (test; contact: me@example.com)', robotsToken: 'FlipScoreBeta/0.2',
  });

  it('makes exactly one feed request (limit=1) after reading robots.txt', async () => {
    const net = fakeInternet();
    const row = await verifySource(src!, deps(net));
    expect(net.calls.map((c) => c.url)).toEqual(['https://saltmarsh.example/robots.txt', 'https://saltmarsh.example/products.json?limit=1&page=1']);
    expect(row).toMatchObject({ reachable: true, httpStatus: 200, shopify: 'yes', robots: 'no-robots', enabled: true });
  });

  it('does not request the feed when robots.txt disallows it', async () => {
    const net = fakeInternet();
    net.state.robots = { status: 200, body: 'User-agent: *\nDisallow: /*.json' };
    const row = await verifySource(src!, deps(net));
    expect(net.calls).toHaveLength(1);
    expect(row).toMatchObject({ robots: 'disallowed', robotsRule: 'Disallow: /*.json', httpStatus: null });
  });

  it('reports refusals and non-Shopify sites', async () => {
    const net = fakeInternet();
    net.state.feed = () => ({ status: 403 });
    expect((await verifySource(src!, deps(net))).note).toMatch(/refusing automated requests/);
    net.state.feed = () => ({ status: 200, body: '<html>a WooCommerce shop</html>' });
    expect(await verifySource(src!, deps(net))).toMatchObject({ shopify: 'no' });
    net.state.feed = () => ({ status: 404, headers: { 'x-shopid': '123' } });
    expect(await verifySource(src!, deps(net))).toMatchObject({ shopify: 'yes', httpStatus: 404 });
  });

  it('prints a table with the requested columns', async () => {
    const net = fakeInternet();
    const table = formatTable([await verifySource(src!, deps(net))]);
    expect(table.split('\n')[0]).toMatch(/source\s+enabled\s+reachable\s+http\s+shopify\s+robots \/products\.json\s+note/);
    expect(table).toMatch(/saltmarsh\s+yes\s+yes\s+200\s+yes\s+no-robots/);
  });
});

describe('registry file', () => {
  it('picks up a hand edit without a restart, and survives a broken one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'flipscore-'));
    const path = join(dir, 'drop_sources.json');
    const write = (sources: unknown, mtime: number) => {
      writeFileSync(path, typeof sources === 'string' ? sources : JSON.stringify({ sources }));
      utimesSync(path, mtime, mtime);
    };
    const file = new RegistryFile(path);
    write([REGISTRY.sources[2]], 1_000);
    expect(file.get()[0]!.enabled).toBe(false);
    write([{ ...REGISTRY.sources[2], enabled: true }], 2_000);
    expect(file.get()[0]!.enabled).toBe(true);
    write('{ "sources": [ oops', 3_000);
    expect(file.get()[0]!.enabled).toBe(true);
    expect(file.error).toMatch(/JSON/);
  });
});

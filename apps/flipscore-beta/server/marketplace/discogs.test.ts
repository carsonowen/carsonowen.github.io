import { describe, expect, it } from 'vitest';
import { Store } from '../db';
import { fakeDiscogs } from '../fixtures/discogs/fakeDiscogs';
import { DiscogsApi, ForbiddenRequest, isAllowed, PersonalTokenAuth } from './discogs/api';
import { DiscogsAdapter, DISCOGS_MEDIA, mediaFromDiscogs, sleeveFromDiscogs, SELLER_SETTINGS_NOTE } from './discogs/adapter';
import { RateQueue, type QueueClock } from './rateQueue';
import { valuesOf } from './adapter';
import type { MarketListing } from '../../src/types';

const TOKEN = 'tok-SENTINEL-3f9a';
const UA = 'FlipScoreTest/1.0 +mailto:test@example.invalid';

function fakeClock(): QueueClock & { t: number; sleeps: number[] } {
  const c = {
    t: 1_000_000,
    sleeps: [] as number[],
    now: () => c.t,
    sleep: async (ms: number) => {
      c.sleeps.push(ms);
      c.t += ms;
    },
  };
  return c;
}

function setup(opts: Parameters<typeof fakeDiscogs>[0] = {}, minIntervalMs = 0) {
  const net = fakeDiscogs(opts);
  const clock = fakeClock();
  const queue = new RateQueue({ minIntervalMs, clock });
  const api = new DiscogsApi({ auth: new PersonalTokenAuth(TOKEN), userAgent: UA, fetchImpl: net.impl, store: new Store(':memory:'), queue });
  const adapter = new DiscogsAdapter(api, 'fictional-seller', () => new Date('2026-12-02T20:00:00Z'));
  return { net, api, adapter, queue, clock };
}

const find = (ls: MarketListing[], id: string) => ls.find((l) => l.listingId === id)!;

describe('Discogs inventory import', () => {
  it('follows pagination: 103 listings over 2 pages, each page requested once', async () => {
    const { net, adapter } = setup();
    const listings = await adapter.importListings();
    expect(listings).toHaveLength(103);
    expect(adapter.lastImportPages).toBe(2);
    const pages = net.calls.filter((c) => c.path.endsWith('/inventory')).map((c) => new URL(c.url).searchParams);
    expect(pages.map((p) => p.get('page'))).toEqual(['1', '2']);
    expect(pages.every((p) => p.get('per_page') === '100')).toBe(true);
  });

  it('maps statuses, conditions, prices and owner-only fields', async () => {
    const { adapter } = setup();
    const ls = await adapter.importListings();
    const a = find(ls, '500001');
    expect(a).toMatchObject({
      marketplace: 'discogs', status: 'for-sale', statusLabel: 'For Sale', price: { value: 49, currency: 'USD' },
      condition: 'NM', sleeveCondition: 'NM', comments: 'Played once. Inner sleeve included.', allowOffers: false,
      item: { itemId: '1001', artist: 'Saint Marrow', title: 'Bone Orchard', format: 'LP, Album, Ltd, Red', year: 2024 },
      owner: { weight: 230, formatQuantity: 1, externalId: null, location: null },
    });
    expect(a.postedAt).toBe('2026-11-20T20:00:00.000Z');
    expect(find(ls, '500006').sleeveCondition).toBe('generic');
    expect(find(ls, '500008').owner.externalId).toBe('lot-ext-1');
    expect(find(ls, '500013').owner.location).toBe('Crate 3');
    expect(find(ls, '500010').status).toBe('sold');
    expect(find(ls, '500011').status).toBe('draft');
    expect(find(ls, '500012').status).toBe('expired');
  });

  it('round-trips every Discogs condition string', () => {
    for (const [g, label] of Object.entries(DISCOGS_MEDIA)) expect(mediaFromDiscogs(label)).toBe(g);
    expect(sleeveFromDiscogs('Not Graded')).toBe('not-graded');
    expect(sleeveFromDiscogs('No Cover')).toBe('no-cover');
    expect(mediaFromDiscogs('Near Mint')).toBeNull();
    expect(mediaFromDiscogs('No Cover')).toBeNull();
  });
});

describe('Discogs market signals', () => {
  const item = (id: string) => ({ marketplace: 'discogs' as const, itemId: id, artist: '', title: '', format: '', year: null, catalogNumber: null, thumb: null, url: null });

  it('reads suggestions per grade, stats and have/want', async () => {
    const { adapter } = setup();
    const s = await adapter.getMarketSignals(item('1001'));
    expect(s.estimates?.find((e) => e.grade === 'NM')).toEqual({ grade: 'NM', price: 52.5, currency: 'USD' });
    expect(s.estimates).toHaveLength(8);
    expect(s.lowestListed).toEqual({ price: 38, currency: 'USD', condition: null });
    expect(s).toMatchObject({ numForSale: 12, have: 800, want: 1200, blockedFromSale: false, estimatesUnavailable: null });
  });

  it('empty price suggestions = none exist ([]), not unavailable', async () => {
    const s = await setup().adapter.getMarketSignals(item('1003'));
    expect(s.estimates).toEqual([]);
    expect(s.estimatesUnavailable).toBeNull();
  });

  it('null stats (nothing for sale) map to no lowest listing and 0 for sale', async () => {
    const s = await setup().adapter.getMarketSignals(item('1004'));
    expect(s.lowestListed).toBeNull();
    expect(s.numForSale).toBe(0);
  });

  it('surfaces the seller-settings error clearly', async () => {
    const s = await setup().adapter.getMarketSignals(item('1005'));
    expect(s.estimates).toBeNull();
    expect(s.estimatesUnavailable).toBe(SELLER_SETTINGS_NOTE);
    expect(s.estimatesUnavailable).toMatch(/seller settings/);
  });

  it('caches suggestions, stats and the release for 24h on disk', async () => {
    const { net, adapter } = setup();
    await adapter.getMarketSignals(item('1001'));
    const n = net.calls.length;
    expect(n).toBe(3);
    await adapter.getMarketSignals(item('1001'));
    expect(net.calls.length).toBe(n);
  });
});

describe('every Discogs request', () => {
  it('carries the User-Agent from .env and the token, and nothing else is required', async () => {
    const { net, adapter } = setup();
    await adapter.importListings();
    await adapter.getMarketSignals({ marketplace: 'discogs', itemId: '1008', artist: '', title: '', format: '', year: null, catalogNumber: null, thumb: null, url: null });
    await adapter.importOrders();
    expect(net.calls.length).toBeGreaterThan(4);
    for (const c of net.calls) {
      expect(c.headers['User-Agent']).toBe(UA);
      expect(c.headers.Authorization).toBe(`Discogs token=${TOKEN}`);
    }
  });

  it('is limited to an allowlist: no deletes, no writes to orders or messages', async () => {
    expect(isAllowed('DELETE', '/marketplace/listings/500001')).toBe(false);
    expect(isAllowed('POST', '/marketplace/orders/99001-1')).toBe(false);
    expect(isAllowed('POST', '/marketplace/orders/99001-1/messages')).toBe(false);
    expect(isAllowed('GET', '/marketplace/orders/99001-1/messages')).toBe(false);
    expect(isAllowed('GET', '/marketplace/orders?page=1')).toBe(true);
    expect(isAllowed('POST', '/marketplace/listings/500001')).toBe(true);
    const { net, api } = setup();
    await expect(api.post('/marketplace/orders/99001-1', { status: 'Shipped' })).rejects.toBeInstanceOf(ForbiddenRequest);
    await expect(api.get('/users/fictional-seller/wants')).rejects.toBeInstanceOf(ForbiddenRequest);
    expect(net.calls).toHaveLength(0);
  });

  it('the adapter has no delete method at all', () => {
    const { adapter } = setup();
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(adapter));
    expect(methods.filter((m) => /delete|remove|cancel|message/i.test(m))).toEqual([]);
  });
});

describe('the rate-limit queue', () => {
  it('spaces requests ~50/min, one at a time', async () => {
    const { adapter, queue } = setup({}, 1_200);
    await Promise.all([adapter.importListings(), adapter.importOrders()]);
    expect(queue.maxInFlight).toBe(1);
    const gaps = queue.starts.slice(1).map((t, i) => t - queue.starts[i]!);
    expect(gaps.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1_200);
  });

  it('pauses when Discogs says the window is nearly used up', async () => {
    let n = 0;
    const { api, queue } = setup({
      override: (_m, path) => (path === '/releases/1' ? new Response('{"id":1}', { status: 200, headers: { 'X-Discogs-Ratelimit': '60', 'X-Discogs-Ratelimit-Remaining': String(n++ === 0 ? 2 : 50) } }) : null),
    });
    await api.get('/releases/1');
    expect(queue.remaining).toBe(2);
    expect(queue.limit).toBe(60);
    await api.get('/releases/1');
    expect(queue.starts[1]! - queue.starts[0]!).toBeGreaterThanOrEqual(10_000);
  });

  it('on 429 waits Retry-After, then retries', async () => {
    let first = true;
    const { api, queue, net } = setup({
      override: (_m, path) => {
        if (path !== '/releases/2') return null;
        if (first) {
          first = false;
          return new Response('{"message":"You are making requests too quickly."}', { status: 429, headers: { 'Retry-After': '7' } });
        }
        return new Response('{"id":2}', { status: 200 });
      },
    });
    await expect(api.get<{ id: number }>('/releases/2')).resolves.toEqual({ id: 2 });
    expect(net.calls).toHaveLength(2);
    expect(queue.starts[1]! - queue.starts[0]!).toBeGreaterThanOrEqual(7_000);
  });
});

describe('writes', () => {
  async function listing(id: string) {
    const { adapter } = setup();
    return find(await adapter.importListings(), id);
  }

  it('dry run: builds the exact edit request (full listing + change), sends nothing, token redacted', async () => {
    const current = await listing('500009');
    const { net, adapter } = setup();
    const r = await adapter.updateListing('500009', { price: 38 }, { dryRun: true, current, expected: valuesOf(current)! });
    expect(r.ok).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(net.calls).toHaveLength(0);
    expect(r.request).toMatchObject({ method: 'POST', url: 'https://api.discogs.com/marketplace/listings/500009' });
    expect(r.request.body).toEqual({
      release_id: 1008, condition: 'Near Mint (NM or M-)', sleeve_condition: 'Near Mint (NM or M-)', price: 38, comments: '',
      allow_offers: true, status: 'For Sale', weight: 230, format_quantity: 1,
    });
    expect(r.request.headers.Authorization).toBe('Discogs token=[redacted]');
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it('live: re-reads the listing, then POSTs the edit', async () => {
    const current = await listing('500013');
    const { net, adapter } = setup();
    const r = await adapter.updateListing('500013', { price: 30 }, { dryRun: false, current, expected: valuesOf(current)! });
    expect(r.ok).toBe(true);
    expect(net.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /marketplace/listings/500013', 'POST /marketplace/listings/500013']);
    expect(net.calls[1]!.body).toMatchObject({ price: 30, location: 'Crate 3', condition: 'Very Good Plus (VG+)', status: 'For Sale' });
    expect(r.response?.status).toBe(204);
  });

  it('live: refuses to write when the listing changed on Discogs since it was proposed', async () => {
    const current = await listing('500009');
    const { net, adapter } = setup();
    net.editOnDiscogs(500009, { price: { value: 25, currency: 'USD' } });
    const r = await adapter.updateListing('500009', { price: 38 }, { dryRun: false, current, expected: valuesOf(current)! });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/changed on Discogs.*price is now 25/);
    expect(net.writes()).toHaveLength(0);
  });

  it('edit rule: Sold listings are refused before any request; Expired ones can be edited without a status', async () => {
    const sold = await listing('500010');
    const { net, adapter } = setup();
    const r = await adapter.updateListing('500010', { price: 50 }, { dryRun: false, current: sold, expected: valuesOf(sold)! });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Sold listings can't be edited/);
    expect(net.writes()).toHaveLength(0);

    const expired = await listing('500012');
    const dry = await adapter.updateListing('500012', { price: 24 }, { dryRun: true, current: expired, expected: valuesOf(expired)! });
    expect(dry.ok).toBe(true);
    expect(dry.request.body).not.toHaveProperty('status');
  });

  it('validates conditions before any write', async () => {
    const current = await listing('500009');
    const { net, adapter } = setup();
    const bad = await adapter.updateListing('500009', { condition: 'Near Mint' as never }, { dryRun: false, current, expected: valuesOf(current)! });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/media condition must be one of/);
    expect(net.writes()).toHaveLength(0);
  });

  it('create: Draft by default, external_id = the lot, live POST returns the new id', async () => {
    const { net, adapter } = setup();
    const draft = { marketplace: 'discogs' as const, lotId: 'lot-abc', itemId: '1008', condition: 'NM' as const, sleeveCondition: 'VG+' as const, price: 38, currency: 'USD', comments: 'Sealed.', allowOffers: false, status: 'draft' as const };
    const dry = await adapter.createListing(draft, { dryRun: true });
    expect(dry.request.body).toEqual({ release_id: 1008, condition: 'Near Mint (NM or M-)', sleeve_condition: 'Very Good Plus (VG+)', price: 38, comments: 'Sealed.', allow_offers: false, status: 'Draft', external_id: 'lot-abc' });
    expect(net.calls).toHaveLength(0);
    const live = await adapter.createListing({ ...draft, status: 'for-sale' }, { dryRun: false });
    expect(live).toMatchObject({ ok: true, listingId: '500200' });
    expect(net.calls[0]!.body).toMatchObject({ status: 'For Sale' });
    const noRelease = await adapter.createListing({ ...draft, itemId: '' }, { dryRun: false });
    expect(noRelease.ok).toBe(false);
  });
});

describe('orders (read-only)', () => {
  it('maps orders; only paid, uncancelled ones count as sales', async () => {
    const { adapter, net } = setup();
    const orders = await adapter.importOrders();
    expect(orders).toHaveLength(5);
    expect(orders.filter((o) => o.countsAsSale).map((o) => o.orderId)).toEqual(['99001-3', '99001-2', '99001-1']);
    expect(orders.find((o) => o.orderId === '99001-3')!.items).toEqual([
      { listingId: null, itemId: '1012', price: { value: 29, currency: 'USD' }, title: 'Dovetail Grey - Carpentry (LP, Album)' },
      { listingId: '400005', itemId: '3005', price: { value: 15, currency: 'USD' }, title: 'The Sundowners Club - Neon Prairie (LP, Album)' },
    ]);
    expect(net.writes()).toHaveLength(0);
  });
});

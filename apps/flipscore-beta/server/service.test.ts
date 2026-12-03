import { describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { createApiHandler, createService } from './api';
import type { FetchLike } from './httpClient';
import { assertPublicHttpUrl, isPrivateAddress } from './stores';
import { parseDiscogsUrl, versionSimilarity } from './discogs';
import { titleMatches } from './ebay';
import type { NewDrop } from '../src/data/inputs';

// ---------------------------------------------------------------------------
// A fake internet: Discogs + one Shopify store. Records every URL requested.
// ---------------------------------------------------------------------------

function fakeFetch(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const routes: [RegExp, unknown][] = [
    [/\/masters\/100\/versions/, {
      versions: [
        { id: 1001, title: 'Bone Orchard', format: 'LP, Album, Limited Edition, Red', released: '2024', major_formats: ['Vinyl'] },
        { id: 1002, title: 'Bone Orchard', format: 'LP, Album, Limited Edition, Clear', released: '2023', major_formats: ['Vinyl'] },
        { id: 1003, title: 'Bone Orchard', format: 'LP, Album, Black', released: '2010', major_formats: ['Vinyl'] },
        { id: 1004, title: 'Bone Orchard', format: 'CD, Album', released: '2010', major_formats: ['CD'] },
      ],
    }],
    [/\/releases\/100(\d)/, (url: string) => {
      const id = Number(/releases\/(\d+)/.exec(url)![1]);
      return {
        id, title: 'Bone Orchard', artists: [{ name: 'Saint Marrow (2)' }], labels: [{ name: 'Saltmarsh Music' }],
        formats: [{ name: 'Vinyl', descriptions: ['LP', 'Limited Edition'], text: 'Red' }], year: 2024, master_id: 100,
        lowest_price: 40 + (id % 10) * 5, num_for_sale: 12, community: { have: 800, want: 1200 }, notes: 'Limited to 500 copies.',
      };
    }],
    [/\/marketplace\/price_suggestions\/100\d/, { 'Near Mint (NM or M-)': { value: 52.5, currency: 'USD' } }],
    [/\/releases\/2002/, { id: 2002, title: 'Bone Orchard', artists: [{ name: 'Saint Marrow' }], master_id: 100, year: 2026, lowest_price: 61, num_for_sale: 3, community: { have: 50, want: 400 } }],
    [/shop\.example\/.*products\/bone-orchard\.js/, {
      title: 'Saint Marrow - Bone Orchard (Black Ice Vinyl)', vendor: 'Saltmarsh Music',
      description: '<p>Limited to 500 copies.</p><p>Limit 2 per customer.</p>', variants: [{ price: 3698, available: true }],
    }],
  ];
  const impl: FetchLike = async (input) => {
    calls.push(input);
    if (input in overrides) return new Response(JSON.stringify(overrides[input]), { status: 200 });
    for (const [re, body] of routes) {
      if (re.test(input)) {
        const data = typeof body === 'function' ? (body as (u: string) => unknown)(input) : body;
        return new Response(JSON.stringify(data), { status: 200 });
      }
    }
    return new Response('{"message":"not found"}', { status: 404 });
  };
  return { impl, calls };
}

function makeService(env: Record<string, string> = {}) {
  const net = fakeFetch();
  const service = createService(
    { FLIPSCORE_DB: ':memory:', DISCOGS_TOKEN: 'test-token', ...env },
    { fetchImpl: net.impl, config: { allowPrivateUrls: false, throttle: false } },
  );
  return { service, net };
}

const newDrop = (over: Partial<NewDrop> = {}): NewDrop => ({
  release: {
    artist: 'Saint Marrow', title: 'Bone Orchard', label: 'Saltmarsh Music', variant: 'black ice, limited',
    pressingSize: 500, releaseDate: '2026-12-01', discogsReleaseId: null, discogsMasterId: 100,
  },
  retailPrice: 36.98, storeName: 'shop.example', storeUrl: 'https://shop.example/products/bone-orchard',
  dropTime: '2026-12-03T17:00:00.000Z', status: 'upcoming', purchaseLimit: { max: 2, scope: 'customer', source: 'parsed', evidence: 'Limit 2 per customer.' },
  ...over,
});

// ---------------------------------------------------------------------------

describe('scoring a drop from Discogs evidence', () => {
  it('builds comparables from vinyl versions of the master and logs a prediction', async () => {
    const { service, net } = makeService();
    const sd = await service.createDrop(newDrop());
    expect(sd.score).not.toBeNull();
    const comps = sd.score!.comparables;
    expect(comps.map((c) => c.release.discogsReleaseId).sort()).toEqual([1001, 1002, 1003]); // CD excluded
    expect(comps[0]!.release.artist).toBe('Saint Marrow'); // "(2)" stripped
    expect(comps.every((c) => c.sales.some((s) => s.kind === 'suggested'))).toBe(true);
    expect(comps.every((c) => c.sales.some((s) => s.kind === 'asking'))).toBe(true);
    // Limited/colour versions beat the old black pressing.
    const sim = Object.fromEntries(comps.map((c) => [c.release.discogsReleaseId, c.similarity]));
    expect(sim[1001]).toBeGreaterThan(sim[1003]!);
    expect(service.listPredictions()).toHaveLength(1);
    expect(net.calls.some((u) => u.includes('price_suggestions'))).toBe(true);
  });

  it('re-scoring writes a new prediction and keeps the old one', async () => {
    const { service } = makeService();
    const sd = await service.createDrop(newDrop());
    await service.rescore(sd.drop.id);
    const preds = service.listPredictions();
    expect(preds).toHaveLength(2);
    expect(new Set(preds.map((p) => p.id)).size).toBe(2);
  });

  it('caches API responses so re-scoring does not refetch', async () => {
    const { service, net } = makeService();
    const sd = await service.createDrop(newDrop());
    const before = net.calls.length;
    await service.rescore(sd.drop.id);
    expect(net.calls.length).toBe(before);
  });

  it('does not call Discogs at all without a token, and says why', async () => {
    const net = fakeFetch();
    const service = createService({ FLIPSCORE_DB: ':memory:' }, { fetchImpl: net.impl, config: { throttle: false } });
    const sd = await service.createDrop(newDrop());
    expect(sd.score).toBeNull();
    expect(sd.unscoredReason).toMatch(/DISCOGS_TOKEN/);
    expect(net.calls.filter((u) => u.includes('discogs.com'))).toEqual([]);
    expect(service.status().discogs).toMatchObject({ enabled: false, authenticated: false });
    // Linking by URL still works offline (ids parsed from the URL, unverified).
    const m = await service.resolveDiscogs('https://www.discogs.com/master/100-Saint-Marrow-Bone-Orchard');
    expect(m).toMatchObject({ type: 'master', id: 100, masterId: 100 });
    expect(m.title).toMatch(/not verified/);
  });

  it('stays unscored with a reason when nothing is linked and eBay is off', async () => {
    const { service } = makeService();
    const sd = await service.createDrop(newDrop({ release: { ...newDrop().release, discogsMasterId: null } }));
    expect(sd.score).toBeNull();
    expect(sd.unscoredReason).toMatch(/Link this drop/);
  });

  it('fills in the master from a linked release, and reads market depth', async () => {
    const { service } = makeService();
    const sd = await service.createDrop(newDrop({ release: { ...newDrop().release, discogsMasterId: null, discogsReleaseId: 2002 } }));
    expect(sd.drop.release.discogsMasterId).toBe(100);
    expect(sd.score?.market).toMatchObject({ numForSale: 3, want: 400 });
  });
});

describe('the audit trail is enforced by the database', () => {
  it('refuses to edit, delete, or re-resolve a prediction', async () => {
    const { service } = makeService();
    await service.createDrop(newDrop());
    const p = service.listPredictions()[0]!;
    const db = (service as unknown as { d: { store: { db: import('node:sqlite').DatabaseSync } } }).d.store.db;
    expect(() => db.prepare('UPDATE predictions SET json = ? WHERE id = ?').run('{}', p.id)).toThrow(/immutable/);
    expect(() => db.prepare('DELETE FROM predictions WHERE id = ?').run(p.id)).toThrow(/cannot be deleted/);
    const outcome = { recordedAt: '2027-01-01', source: 'own-sale' as const, salePrice: 60, platform: 'discogs' as const, netProceeds: 47, realizedNet: 6, profited: true, note: null };
    service.appendOutcome(p.id, outcome);
    expect(() => service.appendOutcome(p.id, outcome)).toThrow(/append-only/);
    expect(() => db.prepare('UPDATE predictions SET outcome_json = ? WHERE id = ?').run('{}', p.id)).toThrow(/already recorded/);
  });
});

describe('bulk lots', () => {
  it('sells a lot off in batches, refuses to oversell, and resolves the drop prediction from the first sale', async () => {
    const { service } = makeService();
    const sd = await service.createDrop(newDrop());
    const lot = service.addLot({
      release: sd.drop.release, quantity: 4, unitCost: 37.98, purchaseDate: '2026-12-03T17:05:00Z',
      platform: 'discogs', listedPrice: 69.99, dropId: sd.drop.id,
    });
    service.recordSale(lot.id, { quantity: 3, unitPrice: 68, shippingChargedPerUnit: 0, platform: 'discogs', date: '2026-12-20T00:00:00Z' });
    expect(() => service.recordSale(lot.id, { quantity: 2, unitPrice: 68, shippingChargedPerUnit: 0, platform: 'discogs', date: '2026-12-21T00:00:00Z' })).toThrow(/only 1 left/);
    const p = service.listPredictions()[0]!;
    expect(p.outcome).toMatchObject({ source: 'own-sale', salePrice: 68, profited: true });
    expect(p.outcome!.note).toMatch(/lot of 4/);
    expect(() => service.updateLot(lot.id, { quantity: 2 })).toThrow(/already sold/);
  });

  it('values remaining copies from the Discogs price suggestion', async () => {
    const { service } = makeService();
    const lot = service.addLot({
      release: { ...newDrop().release, discogsReleaseId: 1001 }, quantity: 10, unitCost: 30,
      purchaseDate: '2026-11-01T00:00:00Z', platform: 'discogs', listedPrice: null, dropId: null,
    });
    const v = (await service.valuations())[lot.id]!;
    expect(v.low).toBeLessThan(52.5);
    expect(v.high).toBeGreaterThan(52.5);
    expect(v.confidence).toBe('medium');
    expect(v.basis).toMatch(/suggestion/);
  });
});

describe('store import', () => {
  it('reads a Shopify product including its purchase limit', async () => {
    const { service } = makeService();
    // Public-address check is DNS-based; bypass it for the fake host.
    const s2 = createService({ FLIPSCORE_DB: ':memory:' }, { fetchImpl: fakeFetch().impl, config: { allowPrivateUrls: true, throttle: false } });
    const draft = await s2.importDrop('https://shop.example/collections/new/products/bone-orchard?variant=9');
    expect(draft.retailPrice).toBe(36.98);
    expect(draft.purchaseLimit).toMatchObject({ max: 2, scope: 'customer' });
    expect(draft.release).toMatchObject({ artist: 'Saint Marrow', title: 'Bone Orchard', pressingSize: 500 });
    void service;
  });

  it('refuses private and loopback addresses', async () => {
    await expect(assertPublicHttpUrl('http://127.0.0.1/admin')).rejects.toThrow(/Private/);
    await expect(assertPublicHttpUrl('http://localhost:5173/api/status')).rejects.toThrow(/Local/);
    await expect(assertPublicHttpUrl('file:///etc/passwd')).rejects.toThrow(/http/);
    expect(isPrivateAddress('192.168.1.10')).toBe(true);
    expect(isPrivateAddress('10.0.0.1')).toBe(true);
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('151.101.1.69')).toBe(false);
  });
});

describe('adapter helpers', () => {
  it('parses Discogs URLs', () => {
    expect(parseDiscogsUrl('https://www.discogs.com/master/1234-Saint-Marrow-Bone-Orchard')).toEqual({ type: 'master', id: 1234 });
    expect(parseDiscogsUrl('https://www.discogs.com/release/98765-Bone-Orchard')).toEqual({ type: 'release', id: 98765 });
    expect(parseDiscogsUrl('https://www.discogs.com/de/release/5-x')).toEqual({ type: 'release', id: 5 });
    expect(parseDiscogsUrl('https://example.com/release/5')).toBeNull();
  });

  it('scores version similarity sensibly', () => {
    expect(versionSimilarity('red vinyl, limited', 'LP, Limited Edition, Red', 2025, 2026)).toBeGreaterThan(
      versionSimilarity('red vinyl, limited', 'LP, Album', 2005, 2026),
    );
  });

  it('matches eBay titles to the record and rejects merch', () => {
    const r = { artist: 'Saint Marrow', title: 'Bone Orchard' };
    expect(titleMatches('SAINT MARROW Bone Orchard LP Black Ice Vinyl /500 NEW SEALED', r)).toBe(true);
    expect(titleMatches('Saint Marrow - Bone Orchard CD', r)).toBe(false);
    expect(titleMatches('Saint Marrow Bone Orchard tour poster', r)).toBe(false);
    expect(titleMatches('Saint Marrow - The Quiet Fire LP', r)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// HTTP layer
// ---------------------------------------------------------------------------

async function call(handler: ReturnType<typeof createApiHandler>, method: string, url: string, body?: unknown) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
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
  return { status, data: JSON.parse(text) as Record<string, unknown> & unknown[] };
}

describe('API', () => {
  it('serves status without leaking secrets', async () => {
    const { service } = makeService({ EBAY_CLIENT_ID: 'id', EBAY_CLIENT_SECRET: 'super-secret' });
    const r = await call(createApiHandler(service), 'GET', '/api/status');
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.data)).not.toMatch(/super-secret|test-token/);
    expect(r.data).toMatchObject({ mode: 'live', discogs: { authenticated: true }, ebay: { enabled: true, soldData: false } });
  });

  it('validates input (400), reports missing things (404) and conflicts (409)', async () => {
    const { service } = makeService();
    const h = createApiHandler(service);
    expect((await call(h, 'POST', '/api/drops', { retailPrice: -1 })).status).toBe(400);
    expect((await call(h, 'GET', '/api/drops/nope')).status).toBe(404);
    expect((await call(h, 'GET', '/api/nothing-here')).status).toBe(404);
    const created = await call(h, 'POST', '/api/drops', newDrop());
    expect(created.status).toBe(200);
    const preds = await call(h, 'GET', '/api/predictions');
    const id = (preds.data as unknown as { id: string }[])[0]!.id;
    const outcome = { recordedAt: '2027-01-01', source: 'own-sale', salePrice: 60, platform: 'discogs', netProceeds: 47, realizedNet: 6, profited: true, note: null };
    expect((await call(h, 'POST', `/api/predictions/${id}/outcome`, { outcome })).status).toBe(200);
    expect((await call(h, 'POST', `/api/predictions/${id}/outcome`, { outcome })).status).toBe(409);
  });

  it('round-trips a bulk lot and a sale', async () => {
    const { service } = makeService();
    const h = createApiHandler(service);
    const lot = await call(h, 'POST', '/api/inventory', {
      release: newDrop().release, quantity: 10, unitCost: 31.5, purchaseDate: '2026-11-01', platform: 'ebay', listedPrice: null, dropId: null,
    });
    expect(lot.status).toBe(200);
    const id = (lot.data as unknown as { id: string }).id;
    const sold = await call(h, 'POST', `/api/inventory/${id}/sales`, { quantity: 4, unitPrice: 55, platform: 'ebay', date: '2026-11-20' });
    expect(sold.status).toBe(200);
    expect((await call(h, 'POST', `/api/inventory/${id}/sales`, { quantity: 7, unitPrice: 55, platform: 'ebay', date: '2026-11-21' })).status).toBe(400);
  });
});

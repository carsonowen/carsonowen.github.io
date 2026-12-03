import { describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { createApiHandler, createService } from './api';
import { fakeDiscogs } from './fixtures/discogs/fakeDiscogs';
import { matchListing } from './listings';
import type { RawListing } from './marketplace/discogs/adapter';
import type { InventoryLot, MarketListing, Release } from '../src/types';

const NOW = new Date('2026-12-02T20:00:00Z');
const TOKEN = 'tok-SENTINEL-3f9a';

const release = (discogsReleaseId: number | null, title = 'Some Album'): Release => ({
  artist: 'Test Artist', title, label: '', variant: '', pressingSize: null, releaseDate: '2024-01-01', discogsReleaseId, discogsMasterId: null,
});

function setup(env: Record<string, string> = {}, fakeOpts: Parameters<typeof fakeDiscogs>[0] = {}) {
  const net = fakeDiscogs(fakeOpts);
  const service = createService(
    { FLIPSCORE_DB: ':memory:', DISCOGS_TOKEN: TOKEN, DISCOGS_USERNAME: 'fictional-seller', DISCOGS_USER_AGENT: 'FlipScoreTest/1.0', ...env },
    { fetchImpl: net.impl, config: { throttle: false }, now: () => NOW, log: () => undefined },
  );
  const lot = (rid: number | null, quantity: number, unitCost: number, purchaseDate = '2026-10-01T00:00:00.000Z') =>
    service.addLot({ release: release(rid), quantity, unitCost, purchaseDate, platform: 'discogs', listedPrice: null, dropId: null });
  // The inventory a seller would have logged with "Bought it".
  const lots = {
    boneOrchard: lot(1001, 2, 40.98),
    signalFade: lot(1008, 1, 20),
    winterArcade: lot(null, 1, 30),
    blueMeridian: lot(1009, 1, 30),
  };
  // 500008 carries external_id = that lot's id (FlipScore sets it when it creates a listing).
  net.setListings((all) => all.map((l) => (l.id === 500008 ? { ...l, external_id: lots.winterArcade.id } : l)));
  const imp = async () => {
    const r = await service.importListings();
    await service.listings.idle();
    return r;
  };
  const row = (id: string) => service.listListings().find((r) => r.key === `discogs:${id}`)!;
  return { service, net, lots, imp, row };
}

describe('import and reconcile', () => {
  it('imports every page, matches on release id then external_id, and queues the rest for cost', async () => {
    const { service, lots, imp, row } = setup();
    const r = await imp();
    expect(r.listings).toBe(103);
    expect(r.pages).toBe(2);
    expect(r.byStatus).toMatchObject({ 'for-sale': 10, sold: 91, draft: 1, expired: 1 });
    expect(r.changes.filter((c) => c.kind === 'new')).toHaveLength(103);

    expect(row('500001')).toMatchObject({ lotId: lots.boneOrchard.id, matchReason: 'release id', costBasis: 40.98 });
    expect(row('500002')).toMatchObject({ lotId: lots.boneOrchard.id });
    expect(row('500009')).toMatchObject({ lotId: lots.signalFade.id, matchReason: 'release id' });
    expect(row('500008')).toMatchObject({ lotId: lots.winterArcade.id, matchReason: 'external id' });
    expect(row('500010')).toMatchObject({ lotId: lots.blueMeridian.id });
    // Unmatched, not sold → Needs cost. No cost is invented for them.
    const needs = service.listListings().filter((x) => !x.lotId && x.listing.status !== 'sold');
    expect(needs.map((x) => x.key).sort()).toEqual(['500003', '500004', '500005', '500006', '500007', '500011', '500012', '500013'].map((i) => `discogs:${i}`));
    expect(r.needsCost).toBe(8);
    expect(needs.every((x) => x.costBasis === null)).toBe(true);
  });

  it('a lot never covers more listings than it has copies', () => {
    const lots = [{ id: 'a', quantity: 1, purchaseDate: '2026-01-01', release: release(1) }, { id: 'b', quantity: 1, purchaseDate: '2026-02-01', release: release(1) }] as InventoryLot[];
    const l = { item: { itemId: '1' }, owner: { externalId: null } } as unknown as MarketListing;
    const itemId = (x: InventoryLot) => String(x.release.discogsReleaseId);
    expect(matchListing(l, lots, new Map(), itemId)).toEqual({ lotId: 'a', reason: 'release id (oldest of 2 lots with copies not yet listed)' });
    expect(matchListing(l, lots, new Map([['a', 1]]), itemId)?.lotId).toBe('b');
    expect(matchListing(l, lots, new Map([['a', 1], ['b', 1]]), itemId)).toBeNull();
    const ext = { ...l, owner: { externalId: 'b' } } as unknown as MarketListing;
    expect(matchListing(ext, lots, new Map(), itemId)).toEqual({ lotId: 'b', reason: 'release id + external id' });
  });

  it('re-import is idempotent and diffs: new, price changed, now sold, now expired', async () => {
    const { net, imp, service, row } = setup();
    await imp();
    const again = await imp();
    expect(again.changes).toEqual([]);
    expect(again.orders.newSales).toBe(0);

    net.setListings((all) => {
      const next = all.map((l): RawListing => {
        if (l.id === 500008) return { ...l, external_id: row('500008').lotId! };
        if (l.id === 500009) return { ...l, price: { value: 36, currency: 'USD' } };
        if (l.id === 500003) return { ...l, status: 'Sold' };
        if (l.id === 500001) return { ...l, status: 'Expired' };
        return l;
      });
      return [{ ...all[0]!, id: 500014, status: 'For Sale', posted: '2026-12-01T10:00:00-08:00' }, ...next];
    });
    const diff = await imp();
    const kinds = Object.fromEntries(diff.changes.map((c) => [c.key, c.kind]));
    expect(kinds).toEqual({ 'discogs:500014': 'new', 'discogs:500009': 'price-changed', 'discogs:500003': 'now-sold', 'discogs:500001': 'now-expired' });
    expect(diff.changes.find((c) => c.kind === 'price-changed')).toMatchObject({ before: '22.00 USD', after: '36.00 USD' });
    // Bone Orchard's lot has 2 copies, both already listed (one now expired), so the new listing needs a cost.
    expect(row('500014').lotId).toBeNull();
    expect((await imp()).changes).toEqual([]);
    expect(service.listProposals()).toEqual([]);
  });
});

describe('judgments', () => {
  it('judges every For Sale, Draft and Expired listing from fixtures, honestly', async () => {
    const { imp, row } = setup();
    await imp();
    const v = (id: string) => row(id).judgment?.verdict;
    expect(v('500001')).toBe('in-line');
    expect(v('500003')).toBe('in-line');
    expect(v('500004')).toBe('cant-judge'); // suggestions {} and no own sales
    expect(v('500005')).toBe('in-line'); // stats null: judged from the suggestion
    expect(v('500006')).toBe('cant-judge'); // seller settings
    expect(v('500007')).toBe('cant-judge'); // 3 have / 4 want
    expect(v('500008')).toBe('stale'); // 120 days
    expect(v('500009')).toBe('underpriced');
    expect(v('500013')).toBe('in-line'); // from your own two sales
    expect(row('500006').judgment!.reasons.map((r) => r.text).join(' ')).toMatch(/seller settings/);
    expect(row('500013').judgment!.confidence).toBe('low');
    expect(row('500009').judgment!.moneyLeftOnTable).toBeGreaterThan(0);
    // Drafts and Expired listings are judged as if relisted today (never "stale"); Sold ones aren't judged.
    for (const id of ['500011', '500012']) {
      const j = row(id).judgment!;
      expect(j.listingStatus).toBe(row(id).listing.status);
      expect(j.verdict).not.toBe('stale');
      expect(j.reasons.map((r) => r.text).join(' ')).toMatch(/not visible to buyers/);
    }
    expect(row('500010').listing.status).toBe('sold');
    expect(row('500010').judgment).toBeNull();
    // Without a cost basis: judgment, but no net profit.
    expect(row('500003').judgment!.netAtCurrent).toBeNull();
    expect(row('500009').judgment!.netAtCurrent).not.toBeNull();
  });

  it('logs judgments immutably and only when something changed', async () => {
    const { service, imp } = setup();
    await imp();
    const n = service.listJudgments().length;
    expect(n).toBe(12); // one per For Sale (10), Draft and Expired listing
    await imp();
    expect(service.listJudgments().length).toBe(n);
    const store = (service as unknown as { d: { store: { db: { prepare: (s: string) => { run: (...a: unknown[]) => unknown } } } } }).d.store;
    expect(() => store.db.prepare("UPDATE listing_judgments SET json = '{}'").run()).toThrow(/immutable/);
    expect(() => store.db.prepare('DELETE FROM listing_judgments').run()).toThrow(/cannot be deleted/);
  });

  it('appends outcomes when a listing is repriced or sells, for the track record', async () => {
    const { service, net, imp, lots } = setup();
    await imp();
    net.setListings((all) => all.map((l) => {
      if (l.id === 500008) return { ...l, external_id: lots.winterArcade.id };
      if (l.id === 500009) return { ...l, price: { value: 36, currency: 'USD' } };
      if (l.id === 500003) return { ...l, status: 'Sold' };
      return l;
    }));
    await imp();
    const j = service.listJudgments();
    const repriced = j.find((x) => x.listingKey === 'discogs:500009' && x.outcome)!;
    expect(repriced.outcome).toMatchObject({ kind: 'repriced', price: 36, via: 'import', withinRange: true, followedAdvice: false });
    const sold = j.find((x) => x.listingKey === 'discogs:500003' && x.outcome)!;
    expect(sold.outcome).toMatchObject({ kind: 'sold', price: 34, withinRange: true });
    // The repriced listing gets a fresh judgment at its new price.
    expect(j.filter((x) => x.listingKey === 'discogs:500009')).toHaveLength(2);
  });

  it('fee check: Discogs\' fee endpoint vs feeSchedules.ts, disagreement flagged', async () => {
    const { service, imp } = setup();
    await imp();
    const d = await service.getListing('discogs:500001');
    expect(d.feeChecks[0]).toMatchObject({ price: 49, marketplaceFee: 4.41, scheduleFee: 4.41, agrees: true });
    const off = setup({}, { fee: (p) => Math.round(p * 0.08 * 100) / 100 });
    await off.imp();
    const d2 = await off.service.getListing('discogs:500001');
    expect(d2.feeChecks[0]).toMatchObject({ agrees: false });
    expect(d2.feeChecks[0]!.note).toMatch(/says 3\.92, feeSchedules\.ts says 4\.41/);
  });
});

describe('orders → your sales (read-only)', () => {
  it('records paid orders as own sales and lot sales, once', async () => {
    const { service, imp, lots } = setup();
    const r = await imp();
    expect(r.orders).toMatchObject({ seen: 3, newSales: 4, recordedToLots: 1, unmatched: 3 });
    const lot = service.listLots().find((l) => l.id === lots.blueMeridian.id)!;
    expect(lot.sales).toHaveLength(1);
    expect(lot.sales[0]).toMatchObject({ quantity: 1, unitPrice: 44, shippingChargedPerUnit: 5, platform: 'discogs' });
    // Order 99001-3 had two items and $8 shipping: $4 each.
    const d = await service.getListing('discogs:500013');
    expect(d.ownSales.map((s) => [s.price.value, s.shippingPerItem])).toEqual([[29, 4], [31, 6]]);
    await imp();
    expect(service.listLots().find((l) => l.id === lots.blueMeridian.id)!.sales).toHaveLength(1);
  });
});

describe('needs cost', () => {
  it('turns unmatched copies of one release into one lot with the cost you enter, then shows net', async () => {
    const { service, imp, row } = setup();
    await imp();
    expect(row('500013').judgment!.netAtCurrent).toBeNull();
    service.setListingCost({ keys: ['discogs:500013'], unitCost: 22, inboundShipping: 5, purchaseDate: '2026-09-01T00:00:00.000Z' });
    await service.listings.idle();
    expect(row('500013')).toMatchObject({ costBasis: 27, matchReason: 'cost entered by hand' });
    expect(row('500013').judgment!.netAtCurrent).not.toBeNull();
    expect(() => service.setListingCost({ keys: ['discogs:500003', 'discogs:500004'], unitCost: 1, inboundShipping: 0, purchaseDate: '2026-09-01T00:00:00.000Z' }))
      .toThrow(/one release/);
  });
});

describe('propose → review → approve', () => {
  it('reprice suggestion shows the before/after diff and supersedes an older one', async () => {
    const { service, imp, row } = setup();
    await imp();
    const p = service.proposeReprice('discogs:500009', null);
    expect(p).toMatchObject({ kind: 'reprice', status: 'pending', verdictBefore: 'underpriced', verdictAfter: 'in-line' });
    expect(p.before!.price).toBe(22);
    expect(p.after.price).toBe(row('500009').judgment!.recommendedPrice);
    expect(p.netAfter!).toBeGreaterThan(p.netBefore!);
    const p2 = service.proposeReprice('discogs:500009', 35);
    expect(service.listProposals().find((x) => x.id === p.id)!.status).toBe('superseded');
    expect(row('500009').pendingProposalId).toBe(p2.id);
  });

  it('refuses to propose edits to Sold listings, or with nothing recommended', async () => {
    const { service, imp } = setup();
    await imp();
    expect(() => service.proposeReprice('discogs:500010', 50)).toThrow(/Sold listings can't be edited; create a new listing/);
    expect(() => service.proposeReprice('discogs:500004', null)).toThrow(/no recommended price/);
  });

  it('writes disabled (default): approving is a dry run that shows the exact request and sends nothing', async () => {
    const { service, net, imp } = setup();
    await imp();
    expect(service.marketplaceStatus().writeMode).toBe('dry-run');
    const p = service.proposeReprice('discogs:500009', 38);
    const before = net.calls.length;
    const [r] = await service.approveProposals([p.id]);
    expect(r).toMatchObject({ ok: true, dryRun: true });
    expect(r!.request).toMatchObject({ method: 'POST', url: 'https://api.discogs.com/marketplace/listings/500009' });
    expect(r!.request!.body).toMatchObject({ release_id: 1008, price: 38, condition: 'Near Mint (NM or M-)' });
    expect(net.calls.length).toBe(before);
    // Still pending: it can be approved for real once writes are on.
    expect(service.listProposals()[0]).toMatchObject({ status: 'pending', lastDryRun: { dryRun: true } });
    expect(service.listWrites()).toHaveLength(1);
    expect(service.listWrites()[0]!.result.dryRun).toBe(true);
  });

  it('writes enabled: approve sends it, logs before/after/response, appends the outcome, and revert goes back through the queue', async () => {
    const { service, net, imp, row } = setup({ MARKETPLACE_WRITES_ENABLED: 'true' });
    await imp();
    expect(service.marketplaceStatus().writeMode).toBe('live');
    const rec = row('500009').judgment!.recommendedPrice!;
    const p = service.proposeReprice('discogs:500009', null);
    const [r] = await service.approveProposals([p.id]);
    await service.listings.idle();
    expect(r).toMatchObject({ ok: true, dryRun: false });
    expect(net.writes().map((c) => `${c.method} ${c.path}`)).toEqual(['POST /marketplace/listings/500009']);
    expect(service.listProposals().find((x) => x.id === p.id)!.status).toBe('applied');
    expect(row('500009').listing.price.value).toBe(rec);
    const w = service.listWrites()[0]!;
    expect(w).toMatchObject({ kind: 'reprice', before: { price: 22 }, after: { price: rec }, result: { ok: true, dryRun: false, response: { status: 204 } } });
    expect(w.at).toBe(NOW.toISOString());
    const outcome = service.listJudgments().find((j) => j.listingKey === 'discogs:500009' && j.outcome)!.outcome!;
    expect(outcome).toMatchObject({ kind: 'repriced', via: 'flipscore', followedAdvice: true });
    // The next import sees no change: FlipScore already knows the new price.
    expect((await service.importListings()).changes).toEqual([]);
    await service.listings.idle();

    const revert = service.proposeRevert(w.id);
    expect(revert).toMatchObject({ kind: 'revert', status: 'pending', revertOf: w.id, before: { price: rec }, after: { price: 22 } });
    await service.approveProposals([revert.id]);
    expect(row('500009').listing.price.value).toBe(22);
    expect(service.listWrites()).toHaveLength(2);
  });

  it('a listing changed on Discogs since the proposal: nothing is sent, the proposal fails, the attempt is logged', async () => {
    const { service, net, imp } = setup({ MARKETPLACE_WRITES_ENABLED: 'true' });
    await imp();
    const p = service.proposeReprice('discogs:500009', 38);
    net.editOnDiscogs(500009, { price: { value: 25, currency: 'USD' } });
    const [r] = await service.approveProposals([p.id]);
    expect(r!.ok).toBe(false);
    expect(r!.error).toMatch(/changed on Discogs/);
    expect(net.writes()).toHaveLength(0);
    expect(service.listProposals()[0]!.status).toBe('failed');
    expect(service.listWrites()[0]!.result.ok).toBe(false);
  });

  it('new listing from a lot: Draft by default, external_id = lot, batch approve', async () => {
    const { service, net, imp } = setup({ MARKETPLACE_WRITES_ENABLED: 'true' });
    await imp();
    const extra = service.addLot({ release: release(1008, 'Signal Fade'), quantity: 2, unitCost: 21, purchaseDate: '2026-11-01T00:00:00.000Z', platform: 'discogs', listedPrice: null, dropId: null });
    const draft = { marketplace: 'discogs' as const, lotId: extra.id, itemId: '1008', condition: 'M' as const, sleeveCondition: 'M' as const, price: 38, currency: 'USD', comments: 'Sealed.', allowOffers: false, status: 'draft' as const };
    const a = service.proposeListing(draft);
    const b = service.proposeListing({ ...draft, status: 'for-sale' });
    expect(() => service.proposeListing(draft)).toThrow(/Every copy left in this lot \(2\)/);
    const results = await service.approveProposals([a.id, b.id]);
    expect(results.every((x) => x.ok && !x.dryRun)).toBe(true);
    const posts = net.writes();
    expect(posts.map((c) => (c.body as { status: string }).status)).toEqual(['Draft', 'For Sale']);
    expect(posts.every((c) => (c.body as { external_id: string }).external_id === extra.id)).toBe(true);
    expect(service.listListings().find((x) => x.key === 'discogs:500200')).toMatchObject({ lotId: extra.id, matchReason: 'created by FlipScore' });
    // A created listing can't be "reverted": that would mean deleting it.
    const w = service.listWrites().find((x) => x.kind === 'create')!;
    expect(() => service.proposeRevert(w.id)).toThrow(/never deletes listings/);
  });

  it('nothing is proposed or written on its own: imports and judging never create proposals', async () => {
    const { service, net, imp } = setup({ MARKETPLACE_WRITES_ENABLED: 'true' });
    await imp();
    await imp();
    expect(service.listProposals()).toEqual([]);
    expect(service.listWrites()).toEqual([]);
    expect(net.writes()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The token never leaves the server
// ---------------------------------------------------------------------------

function call(handler: ReturnType<typeof createApiHandler>, method: string, url: string, body?: unknown): Promise<{ status: number; text: string }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  Object.assign(req, { method, url, headers: {} });
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      set statusCode(s: number) { status = s; },
      get statusCode() { return status; },
      setHeader() {},
      end(text: string) { resolve({ status, text }); },
    } as unknown as ServerResponse;
    void handler(req, res);
  });
}

describe('API', () => {
  it('serves the listings flow, and no response ever contains the token', async () => {
    const { service } = setup();
    const h = createApiHandler(service);
    const texts: string[] = [];
    const go = async (m: string, u: string, b?: unknown) => {
      const r = await call(h, m, u, b);
      texts.push(r.text);
      return r;
    };
    expect((await go('POST', '/api/listings/import')).status).toBe(200);
    await service.listings.idle();
    expect(JSON.parse((await go('GET', '/api/listings')).text)).toHaveLength(103);
    const p = JSON.parse((await go('POST', `/api/listings/${encodeURIComponent('discogs:500009')}/reprice`, {})).text);
    expect(p.kind).toBe('reprice');
    const approved = JSON.parse((await go('POST', '/api/listings/proposals/approve', { ids: [p.id] })).text);
    expect(approved[0].request.headers.Authorization).toBe('Discogs token=[redacted]');
    await go('GET', '/api/listings/writes');
    await go('GET', '/api/listings/status');
    await go('GET', `/api/listings/${encodeURIComponent('discogs:500001')}`);
    expect((await go('POST', `/api/listings/${encodeURIComponent('discogs:500010')}/reprice`, { price: 50 })).status).toBe(400);
    expect((await go('POST', '/api/listings/proposals', { lotId: 'x', itemId: '1', condition: 'Near Mint', price: 10 })).status).toBe(400);
    expect(texts.join('\n')).not.toContain(TOKEN);
  });
});

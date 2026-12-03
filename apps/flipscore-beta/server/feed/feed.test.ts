import { describe, expect, it } from 'vitest';
import type { Drop, FeedRow, FlipScore, Prediction, PredictionOutcome } from '../../src/types';
import { Store } from '../db';
import type { FetchLike } from '../httpClient';
import { ingestFeed } from './feed';
import { FeedPublisher } from './publisher';

const URL_ = 'https://proj.supabase.co';
const SECRET = 'sb_secret_TEST-never-leaves-the-server';

const drop = (id: string, over: Partial<Drop> = {}): Drop => ({
  id,
  release: {
    artist: 'Saint Marrow', title: 'Bone Orchard', label: 'Saltmarsh Music', variant: 'black ice', pressingSize: 500,
    releaseDate: '2026-12-01', discogsReleaseId: 1001, discogsMasterId: 100,
  },
  retailPrice: 36.98, storeName: 'Saltmarsh', storeUrl: 'https://shop.example/products/bone-orchard?variant=1',
  dropTime: '2026-12-03T17:00:00.000Z', status: 'live', purchaseLimit: null,
  source: { sourceId: 'saltmarsh', sourceName: 'Saltmarsh', via: 'monitor', firstEvent: 'new_product', detectedAt: '2026-12-03T17:00:05.000Z' },
  ...over,
});

const prediction = (id: string, dropId: string, at: string): Omit<Prediction, 'outcome'> => ({
  id, dropId, predictedAt: at, release: drop(dropId).release, costBasis: 41.5, platform: 'discogs',
  score: { score: 72, verdict: 'flip' } as unknown as FlipScore,
});

const outcome: PredictionOutcome = {
  recordedAt: '2027-01-05T00:00:00.000Z', source: 'own-sale', salePrice: 70, platform: 'discogs', netProceeds: 60, realizedNet: 18.5, profited: true, note: null,
} as PredictionOutcome;

/** A fake Supabase REST endpoint for feed_drops. */
function fakeSupabase(opts: { failWith?: number } = {}) {
  const table = new Map<string, FeedRow>();
  const requests: { url: string; init: RequestInit }[] = [];
  const impl: FetchLike = async (url, init = {}) => {
    requests.push({ url, init });
    if (opts.failWith) return new Response('{"message":"relation \\"public.feed_drops\\" does not exist"}', { status: opts.failWith });
    for (const row of JSON.parse(String(init.body)) as FeedRow[]) table.set(row.id, row);
    return new Response(null, { status: 201 });
  };
  return { impl, table, requests };
}

function setup(fail?: number) {
  const store = new Store(':memory:');
  const sb = fakeSupabase({ failWith: fail });
  let t = Date.parse('2026-12-03T18:00:00.000Z');
  const pub = new FeedPublisher({ store, url: URL_, secretKey: SECRET, fetchImpl: sb.impl, now: () => new Date((t += 1000)) });
  return { store, sb, pub };
}

describe('feed publisher', () => {
  it('sends every drop with its score history, then only what changed', async () => {
    const { store, sb, pub } = setup();
    store.saveDrop(drop('drp-1'));
    store.saveDrop(drop('drp-2', { status: 'upcoming' }));
    store.setScoreError('drp-2', 'Found by the drop monitor. Link it to its Discogs album to score it.');
    store.insertPrediction(prediction('prd-1', 'drp-1', '2026-12-03T17:01:00.000Z'));

    expect(await pub.syncOnce()).toBe(2);
    expect(sb.table.get('drp-1')!.payload.predictions.map((p) => p.id)).toEqual(['prd-1']);
    expect(sb.table.get('drp-2')!.payload.unscoredReason).toMatch(/Link it to its Discogs album/);
    expect(sb.table.get('drp-1')!.detected_at).toBe('2026-12-03T17:00:05.000Z');

    // Nothing changed: nothing sent.
    expect(await pub.syncOnce()).toBe(0);
    expect(sb.requests).toHaveLength(1);

    // A sell-out and an outcome are both changes.
    store.saveDrop({ ...drop('drp-2'), status: 'sold-out' });
    store.appendOutcome('prd-1', outcome);
    expect(await pub.syncOnce()).toBe(2);
    expect(sb.table.get('drp-2')!.payload.drop.status).toBe('sold-out');
    expect(sb.table.get('drp-1')!.payload.predictions[0]!.outcome).toEqual(outcome);
    expect(pub.status()).toMatchObject({ lastError: null, lastSent: 2, published: 2 });
  });

  it('upserts with the secret key in the apikey header only, to the feed table only', async () => {
    const { store, sb, pub } = setup();
    store.saveDrop(drop('drp-1'));
    await pub.syncOnce();
    const r = sb.requests[0]!;
    expect(r.url).toBe(`${URL_}/rest/v1/feed_drops?on_conflict=id`);
    expect(r.init.method).toBe('POST');
    const h = r.init.headers as Record<string, string>;
    expect(h.apikey).toBe(SECRET);
    expect(h.Prefer).toMatch(/resolution=merge-duplicates/);
    expect(String(r.init.body)).not.toContain(SECRET);
  });

  it('on failure: reports it, and resends next time (nothing is marked sent)', async () => {
    const { store, pub } = setup(404);
    store.saveDrop(drop('drp-1'));
    await expect(pub.syncOnce()).rejects.toThrow(/Supabase HTTP 404.*schema\.sql/);
    expect(pub.status().lastError).toMatch(/404/);
    expect(store.feedHash('drp-1')).toBeNull();
  });

  it('never publishes inventory, listings or settings', async () => {
    const { store, sb, pub } = setup();
    store.saveDrop(drop('drp-1'));
    store.metaSet('anything', 'private');
    await pub.syncOnce();
    const sent = String(sb.requests[0]!.init.body);
    expect(Object.keys(JSON.parse(sent)[0])).toEqual(['id', 'updated_at', 'detected_at', 'payload']);
    expect(Object.keys(JSON.parse(sent)[0].payload)).toEqual(['drop', 'predictions', 'unscoredReason']);
    expect(sent).not.toContain('private');
  });
});

describe('ingesting the feed (web version)', () => {
  async function published() {
    const { store, sb, pub } = setup();
    store.saveDrop(drop('drp-1'));
    store.insertPrediction(prediction('prd-1', 'drp-1', '2026-12-03T17:01:00.000Z'));
    store.saveDrop(drop('drp-2', { status: 'upcoming' }));
    store.setScoreError('drp-2', 'Link it to its Discogs album to score it.');
    await pub.syncOnce();
    return { src: store, rows: () => [...sb.table.values()], pub };
  }

  it('reproduces the drops and their scores', async () => {
    const { src, rows } = await published();
    const local = new Store(':memory:');
    expect(ingestFeed(local, rows())).toEqual({ drops: 2, newPredictions: 1, newOutcomes: 0, skipped: 0 });
    expect(local.listDrops().map((d) => d.id).sort()).toEqual(['drp-1', 'drp-2']);
    expect(local.scoredDrop(local.getDrop('drp-1')!)).toEqual(src.scoredDrop(src.getDrop('drp-1')!));
    expect(local.scoredDrop(local.getDrop('drp-2')!).unscoredReason).toMatch(/Link it to its Discogs album/);
  });

  it('is idempotent, adds new scores, and appends an outcome once', async () => {
    const { src, rows, pub } = await published();
    const local = new Store(':memory:');
    ingestFeed(local, rows());
    expect(ingestFeed(local, rows())).toMatchObject({ newPredictions: 0, newOutcomes: 0 });
    expect(local.listPredictions()).toHaveLength(1);

    src.insertPrediction(prediction('prd-2', 'drp-2', '2026-12-04T09:00:00.000Z'));
    src.appendOutcome('prd-1', outcome);
    await pub.syncOnce();
    expect(ingestFeed(local, rows())).toMatchObject({ newPredictions: 1, newOutcomes: 1 });
    expect(local.getPrediction('prd-1')!.outcome).toEqual(outcome);
    expect(local.scoredDrop(local.getDrop('drp-2')!).score).not.toBeNull();
    // The immutability triggers still hold for fed-in predictions.
    expect(() => local.appendOutcome('prd-1', { ...outcome, salePrice: 1 })).toThrow(/outcome already recorded/);
  });

  it('keeps an outcome recorded locally', async () => {
    const { src, rows, pub } = await published();
    const local = new Store(':memory:');
    ingestFeed(local, rows());
    const mine = { ...outcome, salePrice: 64, note: 'sold it myself' };
    local.appendOutcome('prd-1', mine);
    src.appendOutcome('prd-1', outcome);
    await pub.syncOnce();
    expect(ingestFeed(local, rows())).toMatchObject({ newOutcomes: 0 });
    expect(local.getPrediction('prd-1')!.outcome).toEqual(mine);
  });

  it('skips malformed rows instead of trusting them', () => {
    const local = new Store(':memory:');
    const bad = [
      { id: 'x', updated_at: '', detected_at: null, payload: null },
      { id: 'y', updated_at: '', detected_at: null, payload: { drop: { id: 'not-y' }, predictions: [], unscoredReason: null } },
      { id: 'z', updated_at: '', detected_at: null, payload: { drop: drop('z'), predictions: [{ id: 'p', dropId: 'other', predictedAt: 'x', score: {} }], unscoredReason: null } },
    ] as unknown as FeedRow[];
    expect(ingestFeed(local, bad)).toMatchObject({ drops: 1, skipped: 2, newPredictions: 0 });
    expect(local.listDrops().map((d) => d.id)).toEqual(['z']);
  });
});

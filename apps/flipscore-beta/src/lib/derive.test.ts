import { describe, expect, it } from 'vitest';
import type { FlipScore, InventoryLot, LotSale, Prediction, PredictionOutcome, Release } from '../types';
import { costBasisForRetail } from './assumptions';
import { calibration, effectivePredictions, inRange, isHit, lotMetrics, summarize, wilson, STALE_DAYS } from './derive';
import { netProceeds } from './economics';

const release: Release = {
  artist: 'Test Artist', title: 'Test Title', label: 'Test Label', variant: 'clear',
  pressingSize: null, releaseDate: '2026-01-01', discogsReleaseId: null, discogsMasterId: null,
};

function score(p: number, low = 40, high = 60): FlipScore {
  return {
    predictedLow: low, predictedHigh: high, probabilityOfProfit: p, confidence: 'medium',
    scoredFor: 'discogs', comparables: [], reasoning: '', whatWouldHaveToBeTrue: [],
  };
}

function outcome(profited: boolean, salePrice = 50, realizedNet = profited ? 10 : -10, source: PredictionOutcome['source'] = 'market-30d-median'): PredictionOutcome {
  return { recordedAt: '2026-02-01', source, salePrice, platform: 'discogs', netProceeds: 0, realizedNet, profited, note: null };
}

let seq = 0;
function pred(p: number, o: PredictionOutcome | null, low?: number, high?: number, dropId: string | null = null, at = '2026-01-01'): Prediction {
  return { id: `p${++seq}`, dropId, predictedAt: at, release, costBasis: 30, platform: 'discogs', score: score(p, low, high), outcome: o };
}

describe('isHit / inRange', () => {
  it('is null while pending', () => {
    expect(isHit(pred(0.8, null))).toBeNull();
    expect(inRange(pred(0.8, null))).toBeNull();
  });
  it('scores the directional call at the 50% threshold', () => {
    expect(isHit(pred(0.5, outcome(true)))).toBe(true);
    expect(isHit(pred(0.49, outcome(true)))).toBe(false);
    expect(isHit(pred(0.2, outcome(false)))).toBe(true);
    expect(isHit(pred(0.9, outcome(false)))).toBe(false);
  });
  it('treats the range as inclusive', () => {
    expect(inRange(pred(0.5, outcome(true, 40)))).toBe(true);
    expect(inRange(pred(0.5, outcome(true, 60)))).toBe(true);
    expect(inRange(pred(0.5, outcome(true, 60.01)))).toBe(false);
  });
});

describe('wilson', () => {
  it('brackets the observed proportion', () => {
    const ci = wilson(7, 10);
    expect(ci.lo).toBeLessThan(0.7);
    expect(ci.hi).toBeGreaterThan(0.7);
    expect(ci.lo).toBeGreaterThan(0);
    expect(ci.hi).toBeLessThan(1);
  });
  it('is the whole unit interval with no data', () => {
    expect(wilson(0, 0)).toEqual({ lo: 0, hi: 1 });
  });
  it('narrows as n grows', () => {
    const a = wilson(7, 10);
    const b = wilson(70, 100);
    expect(b.hi - b.lo).toBeLessThan(a.hi - a.lo);
  });
});

describe('calibration', () => {
  it('buckets resolved predictions and reports observed frequency', () => {
    const preds = [
      pred(0.75, outcome(true)), pred(0.7, outcome(true)), pred(0.65, outcome(false)),
      pred(0.1, outcome(false)), pred(1, outcome(true)),
      pred(0.7, null), // pending: excluded
    ];
    const b = calibration(preds, 5);
    expect(b).toHaveLength(5);
    expect(b[3]).toMatchObject({ n: 3, profited: 2 });
    expect(b[3]!.observed).toBeCloseTo(2 / 3);
    expect(b[3]!.meanPredicted).toBeCloseTo(0.7);
    expect(b[0]).toMatchObject({ n: 1, profited: 0 });
    expect(b[4]).toMatchObject({ n: 1, profited: 1 }); // 1.0 lands in the last bucket
    expect(b[1]).toMatchObject({ n: 0, observed: null, ci: null });
  });
});

describe('summarize', () => {
  it('computes hit rate, coverage, Brier score and realised net', () => {
    const preds = [
      pred(0.8, outcome(true, 50, 12, 'own-sale')), // hit, in range
      pred(0.8, outcome(false, 70, -8)), // miss, out of range
      pred(0.3, outcome(false, 45, -5, 'own-sale')), // hit, in range
      pred(0.6, null), // pending
    ];
    const s = summarize(preds);
    expect(s.total).toBe(4);
    expect(s.pending).toBe(1);
    expect(s.n).toBe(3);
    expect(s.hitRate).toBeCloseTo(2 / 3);
    expect(s.coverage).toBeCloseTo(2 / 3);
    expect(s.brier).toBeCloseTo((0.2 ** 2 + 0.8 ** 2 + 0.3 ** 2) / 3);
    expect(s.baseRate).toBeCloseTo(1 / 3);
    expect(s.brierBaseline).toBeCloseTo((1 / 3) * (2 / 3));
    expect(s.realizedNet).toBe(7); // own sales only: 12 + -5
    expect(s.ownSales).toBe(2);
    expect(s.followNet).toBe(4); // called profit (>= 50%): 12 + -8
    expect(s.followCount).toBe(2);
  });
  it('handles an empty record', () => {
    const s = summarize([]);
    expect(s.hitRate).toBeNull();
    expect(s.brier).toBeNull();
    expect(s.realizedNet).toBe(0);
  });
});

describe('costBasisForRetail', () => {
  it('spreads inbound shipping across the copies in one order', () => {
    const one = costBasisForRetail(30, 1);
    const four = costBasisForRetail(30, 4);
    expect(four).toBeLessThan(one);
    expect(one - 30).toBeCloseTo((four - 30) * 4, 2);
  });
  it('rejects a non-positive or fractional quantity', () => {
    expect(() => costBasisForRetail(30, 0)).toThrow(RangeError);
    expect(() => costBasisForRetail(30, 1.5)).toThrow(RangeError);
  });
});

describe('effectivePredictions', () => {
  it('keeps only the latest prediction per drop, and every drop-less one', () => {
    const a1 = pred(0.4, null, 40, 60, 'd1', '2026-01-01');
    const a2 = pred(0.6, null, 40, 60, 'd1', '2026-01-05');
    const b = pred(0.5, null, 40, 60, 'd2', '2026-01-02');
    const loose1 = pred(0.5, null);
    const loose2 = pred(0.5, null);
    const out = effectivePredictions([a1, a2, b, loose1, loose2]);
    expect(out.map((p) => p.id).sort()).toEqual([a2.id, b.id, loose1.id, loose2.id].sort());
  });
});

describe('lotMetrics', () => {
  const asOf = new Date('2026-12-01T00:00:00Z');
  const sale = (quantity: number, unitPrice: number, date = '2026-11-15T00:00:00Z'): LotSale => ({
    id: `s${quantity}-${unitPrice}`, quantity, unitPrice, shippingChargedPerUnit: 0, platform: 'discogs', date,
  });
  const lot = (over: Partial<InventoryLot>): InventoryLot => ({
    id: 'l', release, quantity: 1, unitCost: 30, purchaseDate: '2026-11-01T00:00:00Z', platform: 'discogs',
    listedPrice: null, sales: [], dropId: null, ...over,
  });

  it('flags lots with copies left held longer than the stale threshold', () => {
    expect(lotMetrics(lot({ purchaseDate: '2026-10-02T00:00:00Z' }), undefined, asOf)).toMatchObject({ daysHeld: STALE_DAYS, stale: false });
    expect(lotMetrics(lot({ purchaseDate: '2026-09-30T00:00:00Z' }), undefined, asOf).stale).toBe(true);
  });

  it('tracks a bulk lot sold off in batches', () => {
    const m = lotMetrics(
      lot({ quantity: 10, unitCost: 28, purchaseDate: '2026-08-01T00:00:00Z', sales: [sale(3, 60), sale(2, 50)] }),
      { low: 40, high: 70, confidence: 'medium', asOf: '' },
      asOf,
    );
    expect(m).toMatchObject({ status: 'partial', remaining: 5, sold: 5, stale: true, totalCost: 280, remainingCost: 140 });
    const shared = { shipping: 5.5, supplies: 1.75, platform: 'discogs' as const };
    const expectedRealized = (netProceeds({ salePrice: 60, ...shared }) - 28) * 3 + (netProceeds({ salePrice: 50, ...shared }) - 28) * 2;
    expect(m.realizedNet).toBeCloseTo(expectedRealized, 2);
    expect(m.avgSalePrice).toBe(56);
    const perLow = netProceeds({ salePrice: 40, ...shared }) - 28;
    expect(m.unrealizedLow).toBeCloseTo(perLow * 5, 2);
  });

  it('a fully sold lot is never stale and has no unrealized range', () => {
    const m = lotMetrics(
      lot({ quantity: 2, purchaseDate: '2026-01-01T00:00:00Z', sales: [sale(2, 80, '2026-03-01T00:00:00Z')] }),
      { low: 40, high: 70, confidence: 'medium', asOf: '' },
      asOf,
    );
    expect(m).toMatchObject({ status: 'sold', remaining: 0, stale: false, unrealizedLow: null, daysHeld: 59 });
    expect(m.realizedNet).toBeGreaterThan(0);
  });

  it('reports listed vs unlisted for untouched lots', () => {
    expect(lotMetrics(lot({ listedPrice: 50 }), undefined, asOf).status).toBe('listed');
    expect(lotMetrics(lot({}), undefined, asOf).status).toBe('unlisted');
  });
});

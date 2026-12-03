import { describe, expect, it } from 'vitest';
import type { Comparable, ComparableSale, EvidenceKind, Release } from '../types';
import { ASKING_PRICE_DISCOUNT, scoreDrop } from './model';

const release = (over: Partial<Release> = {}): Release => ({
  artist: 'A', title: 'T', label: 'L', variant: 'red', pressingSize: 500,
  releaseDate: '2026-12-01', discogsReleaseId: null, discogsMasterId: 1, ...over,
});

const pts = (kind: EvidenceKind, prices: number[]): ComparableSale[] =>
  prices.map((price, i) => ({ date: `2026-0${(i % 9) + 1}-01`, price, platform: 'discogs', kind }));

const comp = (similarity: number, sales: ComparableSale[], over: Partial<Release> = {}): Comparable => ({
  release: release(over), retailPrice: 30, similarity, sales,
});

describe('scoreDrop', () => {
  it('refuses to score with no price evidence', () => {
    const r = scoreDrop({ release: release(), retailPrice: 30, comparables: [], scoredFor: 'discogs' });
    expect(r.score).toBeNull();
    expect(r.reason).toMatch(/no price evidence/i);
    const r2 = scoreDrop({ release: release(), retailPrice: 30, comparables: [comp(0.8, [])], scoredFor: 'discogs' });
    expect(r2.score).toBeNull();
  });

  it('caps asking-price-only evidence at low confidence', () => {
    const comps = [1, 2, 3, 4, 5].map(() => comp(0.9, pts('asking', [80, 82, 85])));
    const r = scoreDrop({ release: release(), retailPrice: 30, comparables: comps, scoredFor: 'discogs' });
    expect(r.score?.confidence).toBe('low');
    expect(r.score?.reasoning).toMatch(/asking/i);
  });

  it('discounts asking prices', () => {
    const asking = scoreDrop({ release: release(), retailPrice: 30, comparables: [comp(0.9, pts('asking', [100]))], scoredFor: 'discogs' });
    const suggested = scoreDrop({ release: release(), retailPrice: 30, comparables: [comp(0.9, pts('suggested', [100]))], scoredFor: 'discogs' });
    const mid = (s: { predictedLow: number; predictedHigh: number }) => Math.sqrt(s.predictedLow * s.predictedHigh);
    expect(mid(asking.score!)).toBeLessThan(mid(suggested.score!));
    expect(mid(asking.score!)).toBeCloseTo(100 * ASKING_PRICE_DISCOUNT, -1);
  });

  it('can reach high confidence with several similar, agreeing, sales-based comps and a known run', () => {
    const comps = [0.9, 0.85, 0.8, 0.75].map((s) => comp(s, [...pts('suggested', [70]), ...pts('sold', [68, 72, 71])]));
    const r = scoreDrop({ release: release(), retailPrice: 30, comparables: comps, scoredFor: 'discogs' });
    expect(r.score?.confidence).toBe('high');
    expect(r.score!.whatWouldHaveToBeTrue).toEqual([]);
  });

  it('drops to low confidence when the pressing size is unknown and comps are few', () => {
    const comps = [comp(0.9, pts('suggested', [70])), comp(0.85, pts('suggested', [72]))];
    const r = scoreDrop({ release: release({ pressingSize: null }), retailPrice: 30, comparables: comps, scoredFor: 'discogs' });
    expect(r.score?.confidence).toBe('low');
    expect(r.score!.whatWouldHaveToBeTrue.length).toBeGreaterThan(0);
  });

  it('widens the range when comps disagree', () => {
    const agree = [0.9, 0.85, 0.8].map((s) => comp(s, pts('suggested', [70, 72])));
    const disagree = [comp(0.9, pts('suggested', [30])), comp(0.85, pts('suggested', [70])), comp(0.8, pts('suggested', [160]))];
    const width = (cs: Comparable[]) => {
      const s = scoreDrop({ release: release(), retailPrice: 30, comparables: cs, scoredFor: 'discogs' }).score!;
      return s.predictedHigh / s.predictedLow;
    };
    expect(width(disagree)).toBeGreaterThan(width(agree));
  });

  it('probability of profit falls as retail rises', () => {
    const comps = [0.9, 0.85, 0.8].map((s) => comp(s, pts('suggested', [60, 64])));
    const p = (retail: number) => scoreDrop({ release: release(), retailPrice: retail, comparables: comps, scoredFor: 'discogs' }).score!.probabilityOfProfit;
    expect(p(20)).toBeGreaterThan(p(35));
    expect(p(35)).toBeGreaterThan(p(55));
    for (const r of [20, 35, 55]) {
      expect(p(r)).toBeGreaterThanOrEqual(0.01);
      expect(p(r)).toBeLessThanOrEqual(0.99);
    }
  });

  it('always returns a real range', () => {
    const r = scoreDrop({ release: release(), retailPrice: 30, comparables: [comp(0.9, pts('sold', [50, 50, 50]))], scoredFor: 'ebay' });
    expect(r.score!.predictedLow).toBeLessThan(r.score!.predictedHigh);
    expect(r.score!.scoredFor).toBe('ebay');
  });
});

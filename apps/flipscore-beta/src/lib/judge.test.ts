import { describe, expect, it } from 'vitest';
import type { MarketListing, MarketSignals } from '../types';
import { DISCOGS_FEES } from './feeSchedules';
import { editRefusal, listingValueProblems } from './grades';
import { followedAdvice, judgeListing, proceedsAt, suggestedAction, verdictAt, type JudgeInput } from './judge';

const NOW = new Date('2026-12-02T20:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

const listing = (over: Partial<MarketListing> = {}): MarketListing => ({
  marketplace: 'discogs', listingId: '1', status: 'for-sale', statusLabel: 'For Sale', price: { value: 49, currency: 'USD' },
  condition: 'NM', sleeveCondition: 'NM', postedAt: daysAgo(12), comments: '', allowOffers: false,
  item: { marketplace: 'discogs', itemId: '1001', artist: 'Saint Marrow', title: 'Bone Orchard', format: 'LP', year: 2024, catalogNumber: null, thumb: null, url: null },
  url: null, owner: { location: null, externalId: null, weight: null, formatQuantity: null, quantity: null },
  ...over,
});

// Shaped like server/fixtures/discogs/market.json release 1001, after the adapter maps it.
const signals = (over: Partial<MarketSignals> = {}): MarketSignals => ({
  marketplace: 'discogs', itemId: '1001', fetchedAt: NOW.toISOString(),
  estimates: [{ grade: 'NM', price: 52.5, currency: 'USD' }, { grade: 'VG+', price: 40.95, currency: 'USD' }],
  estimatesUnavailable: null, lowestListed: { price: 38, currency: 'USD', condition: null }, numForSale: 12,
  blockedFromSale: false, have: 800, want: 1200,
  ...over,
});

const judge = (over: Partial<JudgeInput> = {}) =>
  judgeListing({ listing: listing(), signals: signals(), costBasis: 40.98, ownSales: [], feeSchedule: DISCOGS_FEES, now: NOW, priceChangedAt: null, ...over });

describe('listing judgments', () => {
  it('in line: a range around the suggestion for my grade, with net at both prices', () => {
    const j = judge();
    expect(j.verdict).toBe('in-line');
    expect(j.recommendedLow).toBe(41);
    expect(j.recommendedHigh).toBe(67);
    expect(j.confidence).toBe('medium');
    expect(j.recommendedPrice).toBe(52.5);
    expect(j.recommendedPrice!).toBeGreaterThanOrEqual(j.recommendedLow!);
    expect(j.recommendedPrice!).toBeLessThanOrEqual(j.recommendedHigh!);
    expect(j.netAtCurrent).toBeCloseTo(proceedsAt(49, DISCOGS_FEES) - 40.98, 2);
    expect(j.netAtRecommended).not.toBeNull();
    expect(j.moneyLeftOnTable).toBe(0);
    expect(suggestedAction(j)).toBe('Keep');
  });

  it('labels the suggestion as Discogs\' estimate, not a sale price', () => {
    const j = judge();
    const est = j.reasons.find((r) => r.signal === 'estimate')!.text;
    expect(est).toMatch(/Discogs' price suggestion for NM or M-/);
    expect(est).toMatch(/not a sale price/);
  });

  it('never compares the lowest listing like-for-like when its condition is unknown', () => {
    const j = judge({ signals: signals({ lowestListed: { price: 12, currency: 'USD', condition: null }, numForSale: 2 }) });
    expect(j.reasons.find((r) => r.signal === 'lowest')!.text).toMatch(/doesn't say that copy's condition.*worse copy/);
    // A $12 lowest listing doesn't drag the range down.
    expect(j.recommendedLow).toBe(41);
    const same = judge({ signals: signals({ lowestListed: { price: 45, currency: 'USD', condition: 'NM' } }) });
    expect(same.reasons.find((r) => r.signal === 'lowest')!.text).toMatch(/same condition/);
  });

  it("many copies listed far below the range contradict the estimate: can't judge from it alone", () => {
    // Real case: a CD estimated at $19.51 with 27 copies listed from $0.99.
    const cheap = signals({ estimates: [{ grade: 'NM', price: 19.51, currency: 'USD' }], lowestListed: { price: 0.99, currency: 'USD', condition: null }, numForSale: 27 });
    const j = judge({ listing: listing({ price: { value: 2.94, currency: 'USD' } }), signals: cheap, costBasis: null });
    expect(j.verdict).toBe('cant-judge');
    expect(j.recommendedPrice).toBeNull();
    expect(j.moneyLeftOnTable).toBe(0);
    expect(j.reasons[0]!.text).toMatch(/Can't judge: Discogs' estimate \(\$19\.51\) conflicts with the live market\. 27 copies are for sale from \$0\.99/);
    // Your own sales can still carry it, at low confidence.
    const withSales = judge({ listing: listing({ price: { value: 2.94, currency: 'USD' } }), signals: cheap, costBasis: null, ownSales: [{ price: 14, soldAt: daysAgo(30), condition: 'NM' }, { price: 16, soldAt: daysAgo(60), condition: 'NM' }] });
    expect(withSales.verdict).toBe('underpriced');
    expect(withSales.confidence).toBe('low');
    expect(withSales.reasons.some((r) => /set aside: the range comes from your own sales alone/.test(r.text))).toBe(true);
    // ...from your sales alone ($14, $16), not blended with the $19.51 estimate.
    expect(withSales.recommendedLow).toBe(9);
    expect(withSales.recommendedHigh).toBe(24);
    // One or two cheap copies aren't enough to overrule it (they may be worse copies).
    expect(judge({ signals: signals({ lowestListed: { price: 12, currency: 'USD', condition: null }, numForSale: 2 }) }).verdict).toBe('in-line');
    // Nor is a lowest listing only a little under the floor.
    expect(judge({ signals: signals({ lowestListed: { price: 35, currency: 'USD', condition: null }, numForSale: 30 }) }).verdict).toBe('in-line');
  });

  it('cheap items get $0.50 steps, not whole dollars', () => {
    const j = judge({ listing: listing({ price: { value: 2.5, currency: 'USD' } }), signals: signals({ estimates: [{ grade: 'NM', price: 2.55, currency: 'USD' }], lowestListed: null, numForSale: 8 }), costBasis: null });
    expect([j.recommendedLow, j.recommendedHigh, j.recommendedPrice]).toEqual([2, 3.5, 2.5]);
    expect(j.verdict).toBe('in-line');
  });

  it('underpriced: says how much is left on the table, after fees', () => {
    const j = judge({ listing: listing({ price: { value: 22, currency: 'USD' } }) });
    expect(j.verdict).toBe('underpriced');
    expect(j.moneyLeftOnTable).toBeCloseTo(proceedsAt(52.5, DISCOGS_FEES) - proceedsAt(22, DISCOGS_FEES), 2);
    expect(suggestedAction(j)).toBe('Raise to $52.50');
  });

  it('overpriced', () => {
    const j = judge({ listing: listing({ price: { value: 90, currency: 'USD' } }) });
    expect(j.verdict).toBe('overpriced');
    expect(suggestedAction(j)).toBe('Lower to $52.50');
  });

  it("missing suggestion and no sales of my own → can't judge, with the reason", () => {
    const empty = judge({ signals: signals({ estimates: [] }) });
    expect(empty.verdict).toBe('cant-judge');
    expect(empty.recommendedLow).toBeNull();
    expect(empty.recommendedPrice).toBeNull();
    expect(empty.reasons[0]!.text).toMatch(/^Can't judge: no price suggestion/);
    expect(empty.reasons.some((r) => /no price suggestion for this release/.test(r.text))).toBe(true);
    // Net at current still shows (cost is known), but nothing is recommended.
    expect(empty.netAtCurrent).not.toBeNull();
    expect(empty.netAtRecommended).toBeNull();
  });

  it('suggestions unavailable (seller settings) carries that reason through', () => {
    const j = judge({ signals: signals({ estimates: null, estimatesUnavailable: 'fill in your seller settings' }) });
    expect(j.verdict).toBe('cant-judge');
    expect(j.reasons.map((r) => r.text).join(' ')).toMatch(/seller settings/);
  });

  it('a suggestion for other grades but not mine is not used', () => {
    const j = judge({ listing: listing({ condition: 'G' }) });
    expect(j.verdict).toBe('cant-judge');
    expect(j.reasons.map((r) => r.text).join(' ')).toMatch(/not G/);
  });

  it('null stats (nothing for sale) still judges from the suggestion', () => {
    const j = judge({ signals: signals({ lowestListed: null, numForSale: 0 }) });
    expect(j.verdict).toBe('in-line');
    expect(j.reasons.find((r) => r.signal === 'lowest')!.text).toMatch(/Nobody else has it for sale/);
  });

  it("thin community and no own sales → can't judge", () => {
    const j = judge({ signals: signals({ have: 3, want: 4 }) });
    expect(j.verdict).toBe('cant-judge');
    expect(j.reasons[0]!.text).toMatch(/only 3 owners and 4 wants/);
  });

  it('no market data at all', () => {
    expect(judge({ signals: null }).verdict).toBe('cant-judge');
  });

  it('my own sales alone can judge (low confidence), and raise confidence when they agree with the estimate', () => {
    const own = [{ price: 29, soldAt: daysAgo(6), condition: 'VG+' as const }, { price: 31, soldAt: daysAgo(70), condition: 'VG+' as const }];
    const solo = judge({ signals: signals({ estimates: [] }), ownSales: own, listing: listing({ condition: 'VG+', price: { value: 33, currency: 'USD' } }) });
    expect(solo.verdict).toBe('in-line');
    expect(solo.confidence).toBe('low');
    expect(solo.reasons.find((r) => r.signal === 'own-sales')!.text).toMatch(/sold this release 2 times, median \$30\.00.*real sale prices/);
    const agree = judge({ ownSales: [{ price: 50, soldAt: daysAgo(5), condition: 'NM' }, { price: 54, soldAt: daysAgo(9), condition: 'NM' }] });
    expect(agree.confidence).toBe('high');
  });

  it('stale: past the threshold with no price change, suggests a cut but never below the range', () => {
    const j = judge({ listing: listing({ postedAt: daysAgo(120), price: { value: 60, currency: 'USD' } }) });
    expect(j.verdict).toBe('stale');
    expect(j.recommendedPrice).toBe(52.5);
    expect(suggestedAction(j)).toBe('Cut to $52.50');
    // A recent price change resets the clock.
    expect(judge({ listing: listing({ postedAt: daysAgo(120) }), priceChangedAt: daysAgo(10) }).verdict).toBe('in-line');
    // The threshold is configurable.
    expect(judge({ listing: listing({ postedAt: daysAgo(40) }), staleAfterDays: 30 }).verdict).toBe('stale');
    // Already at the bottom of the range and still unsold: no cut.
    const bottom = judge({ listing: listing({ postedAt: daysAgo(120), price: { value: 41, currency: 'USD' } }) });
    expect(bottom.recommendedPrice).toBeNull();
  });

  it('no cost basis: market judgment, but no net profit', () => {
    const j = judge({ costBasis: null });
    expect(j.verdict).toBe('in-line');
    expect(j.netAtCurrent).toBeNull();
    expect(j.netAtRecommended).toBeNull();
    expect(j.proceedsAtCurrent).toBeGreaterThan(0);
  });

  it("doesn't lean low when every competitor is dearer, and says your sales may be out of date", () => {
    // Real case: 3 sales in Nov 2023 at ~$61-65; today 18 copies ask $122+, estimate $209.74.
    const j = judge({
      listing: listing({ price: { value: 64.99, currency: 'USD' } }),
      signals: signals({ estimates: [{ grade: 'NM', price: 209.74, currency: 'USD' }], lowestListed: { price: 122, currency: 'USD', condition: null }, numForSale: 18 }),
      ownSales: [{ price: 64.99, soldAt: '2023-11-20T15:20:02Z', condition: 'NM' }, { price: 61.01, soldAt: '2023-11-07T21:36:08Z', condition: 'NM' }, { price: 61.01, soldAt: '2023-11-03T20:37:33Z', condition: 'NM' }],
    });
    expect(j.confidence).toBe('low');
    expect(j.recommendedPrice).toBe(61); // the median of your sales, not shaded down
    const text = j.reasons.map((r) => r.text).join(' ');
    expect(text).toMatch(/last in Nov 2023/);
    expect(text).toMatch(/None of them is listed under \$61\.01, so the recommendation doesn't lean lower/);
    expect(text).toMatch(/Every copy for sale is listed above this range \(cheapest \$122\.00\).*your own sales may be out of date/);
  });

  it('heavy competition leans low; scarcity leans high', () => {
    const heavy = judge({ signals: signals({ numForSale: 31 }) });
    expect(heavy.recommendedPrice!).toBeLessThan(52.5);
    const scarce = judge({ signals: signals({ numForSale: 1, have: 40, want: 220 }) });
    expect(scarce.recommendedPrice!).toBeGreaterThan(52.5);
  });

  it('ignores signals in a different currency', () => {
    const j = judge({ listing: listing({ price: { value: 49, currency: 'EUR' } }) });
    expect(j.verdict).toBe('cant-judge');
  });

  it('verdictAt and followedAdvice', () => {
    const j = judge();
    expect(verdictAt(30, j)).toBe('underpriced');
    expect(verdictAt(50, j)).toBe('in-line');
    expect(verdictAt(80, j)).toBe('overpriced');
    expect(followedAdvice(52, j)).toBe(true);
    expect(followedAdvice(45, j)).toBe(false);
  });
});

describe('condition validation and the edit rule', () => {
  const ok = { price: 38, currency: 'USD', condition: 'NM' as const, sleeveCondition: 'no-cover' as const, comments: '', allowOffers: false, status: 'for-sale' as const };

  it('accepts valid grades, rejects anything else', () => {
    expect(listingValueProblems(ok)).toEqual([]);
    expect(listingValueProblems({ ...ok, condition: 'Near Mint' as never })[0]).toMatch(/media condition must be one of M, NM, VG\+/);
    expect(listingValueProblems({ ...ok, condition: 'no-cover' as never })).toHaveLength(1);
    expect(listingValueProblems({ ...ok, sleeveCondition: 'Mint' as never })[0]).toMatch(/sleeve condition/);
    expect(listingValueProblems({ ...ok, price: 0 })[0]).toMatch(/positive/);
    expect(listingValueProblems({ ...ok, price: 12.345 })[0]).toMatch(/two decimals/);
  });

  it('only For Sale, Draft and Expired can be edited; Sold needs a new listing', () => {
    expect(editRefusal('for-sale', 'For Sale')).toBeNull();
    expect(editRefusal('draft', 'Draft')).toBeNull();
    expect(editRefusal('expired', 'Expired')).toBeNull();
    expect(editRefusal('sold', 'Sold')).toMatch(/create a new listing/);
    expect(editRefusal('suspended', 'Suspended')).toMatch(/Only For Sale, Draft or Expired/);
  });
});

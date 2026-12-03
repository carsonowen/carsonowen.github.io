import { describe, expect, it } from 'vitest';
import {
  breakEvenPrice,
  feeLines,
  flipOutcome,
  netProceeds,
  saleBreakdown,
} from './economics';
import {
  DISCOGS_FEES,
  EBAY_FEES,
  FEE_SCHEDULES,
  PLACEHOLDER_DISCOGS_PAYMENT_FIXED,
  PLACEHOLDER_DISCOGS_PAYMENT_RATE,
  PLACEHOLDER_DISCOGS_SELLING_FEE_CAP,
  PLACEHOLDER_DISCOGS_SELLING_FEE_RATE,
  PLACEHOLDER_EBAY_FVF_BAND_1_LIMIT,
  PLACEHOLDER_EBAY_FVF_RATE_BAND_1,
  PLACEHOLDER_EBAY_FVF_RATE_BAND_2,
  PLACEHOLDER_EBAY_PER_ORDER_FEE_LARGE,
  PLACEHOLDER_EBAY_PER_ORDER_FEE_SMALL,
  PLACEHOLDER_EBAY_PER_ORDER_FEE_THRESHOLD,
  hasUnverifiedRates,
  validateSchedule,
  type FeeSchedule,
} from './feeSchedules';

// ---------------------------------------------------------------------------
// Synthetic schedules with round numbers so expectations are hand-checkable.
// These are test fixtures, not real platform rates.
// ---------------------------------------------------------------------------

const SRC = 'https://example.test/fees';

/** Flat 10%, nothing else. */
const FLAT_10: FeeSchedule = {
  platform: 'discogs',
  displayName: 'flat-10',
  verifiedOn: '2026-01-01',
  components: [
    { kind: 'percent', key: 'pct', label: 'pct', source: SRC, verified: true, bands: [{ upTo: null, rate: 0.1 }], maxFee: null },
  ],
};

/** 10% up to $100, 5% above; $1 fixed up to $50, $2 above. */
const BANDED: FeeSchedule = {
  platform: 'ebay',
  displayName: 'banded',
  verifiedOn: '2026-01-01',
  components: [
    {
      kind: 'percent', key: 'pct', label: 'pct', source: SRC, verified: true, maxFee: null,
      bands: [{ upTo: 100, rate: 0.1 }, { upTo: null, rate: 0.05 }],
    },
    {
      kind: 'fixed', key: 'fixed', label: 'fixed', source: SRC, verified: true,
      bands: [{ upTo: 50, amount: 1 }, { upTo: null, amount: 2 }],
    },
  ],
};

/** 10% plus a big fixed-fee step at $50 ($1 at or under, $6 over). */
const STEP: FeeSchedule = {
  platform: 'ebay',
  displayName: 'step',
  verifiedOn: '2026-01-01',
  components: [
    { kind: 'percent', key: 'pct', label: 'pct', source: SRC, verified: true, bands: [{ upTo: null, rate: 0.1 }], maxFee: null },
    { kind: 'fixed', key: 'fixed', label: 'fixed', source: SRC, verified: true, bands: [{ upTo: 50, amount: 1 }, { upTo: null, amount: 6 }] },
  ],
};

/** 10% capped at $5 per order. */
const CAPPED: FeeSchedule = {
  platform: 'discogs',
  displayName: 'capped',
  verifiedOn: '2026-01-01',
  components: [
    { kind: 'percent', key: 'pct', label: 'pct', source: SRC, verified: true, bands: [{ upTo: null, rate: 0.1 }], maxFee: 5 },
  ],
};

const base = { shipping: 5, supplies: 1, platform: 'discogs' as const };

// ---------------------------------------------------------------------------

describe('fee schedules', () => {
  it.each(Object.values(FEE_SCHEDULES))('$displayName table is structurally valid', (schedule) => {
    expect(validateSchedule(schedule)).toEqual([]);
  });

  it('every component carries an https source URL', () => {
    for (const s of Object.values(FEE_SCHEDULES)) {
      for (const c of s.components) expect(c.source).toMatch(/^https:\/\//);
    }
  });

  it('flags the real tables as unverified until someone checks them', () => {
    // Deliberately fails once someone verifies the tables, as a reminder to
    // update this test (and the README) at the same time.
    expect(hasUnverifiedRates(DISCOGS_FEES)).toBe(true);
    expect(hasUnverifiedRates(EBAY_FEES)).toBe(true);
    expect(hasUnverifiedRates(FLAT_10)).toBe(false);
  });

  it('validateSchedule catches malformed tables', () => {
    const bad: FeeSchedule = {
      ...FLAT_10,
      components: [
        { kind: 'percent', key: 'a', label: 'a', source: 'http://insecure', verified: true, maxFee: null,
          bands: [{ upTo: 100, rate: 0.6 }, { upTo: 50, rate: 0.6 }] },
        { kind: 'percent', key: 'b', label: 'b', source: SRC, verified: true, maxFee: null,
          bands: [{ upTo: null, rate: 0.5 }] },
      ],
    };
    const problems = validateSchedule(bad);
    expect(problems.some((p) => p.includes('https'))).toBe(true);
    expect(problems.some((p) => p.includes('unbounded'))).toBe(true);
    expect(problems.some((p) => p.includes('strictly increase'))).toBe(true);
    expect(problems.some((p) => p.includes('< 100%'))).toBe(true);
  });
});

describe('netProceeds', () => {
  it('subtracts percentage fee, shipping and supplies', () => {
    // 50 - 5.00 fee - 5 ship - 1 supplies
    expect(netProceeds({ ...base, salePrice: 50, feeSchedule: FLAT_10 })).toBe(39);
  });

  it('handles zero shipping and zero supplies', () => {
    expect(netProceeds({ salePrice: 50, shipping: 0, supplies: 0, platform: 'discogs', feeSchedule: FLAT_10 })).toBe(45);
  });

  it('can go negative when the sale is tiny', () => {
    // 4 - 0.40 - 5 - 1
    expect(netProceeds({ ...base, salePrice: 4, feeSchedule: FLAT_10 })).toBe(-2.4);
  });

  it('includes shipping charged to the buyer in both revenue and the fee base', () => {
    // revenue 50 + 6 = 56; fee 5.60; minus postage 5 and supplies 1
    expect(netProceeds({ ...base, salePrice: 50, shippingCharged: 6, feeSchedule: FLAT_10 })).toBe(44.4);
  });

  it('applies marginal percentage bands slice by slice', () => {
    // fee on 200: 10% of first 100 (10) + 5% of next 100 (5) = 15; fixed $2
    expect(netProceeds({ ...base, salePrice: 200, feeSchedule: BANDED })).toBe(200 - 15 - 2 - 6);
  });

  it('treats band limits as inclusive', () => {
    // exactly 100 -> all at 10% (10); fixed $2 because 100 > 50
    expect(netProceeds({ ...base, salePrice: 100, feeSchedule: BANDED })).toBe(100 - 10 - 2 - 6);
    // exactly 50 -> fixed fee still the small one
    expect(netProceeds({ ...base, salePrice: 50, feeSchedule: BANDED })).toBe(50 - 5 - 1 - 6);
    // one cent over 50 -> large fixed fee
    expect(netProceeds({ ...base, salePrice: 50.01, feeSchedule: BANDED })).toBeCloseTo(50.01 - 5 - 2 - 6, 10);
  });

  it('caps a percentage component at maxFee', () => {
    expect(netProceeds({ ...base, salePrice: 40, feeSchedule: CAPPED })).toBe(40 - 4 - 6);
    expect(netProceeds({ ...base, salePrice: 500, feeSchedule: CAPPED })).toBe(500 - 5 - 6);
  });

  it('rounds each fee line to the cent, half up', () => {
    // 10% of 12.35 = 1.235 -> 1.24
    const lines = feeLines({ salePrice: 12.35, platform: 'discogs', feeSchedule: FLAT_10 });
    expect(lines[0]?.amount).toBe(1.24);
    expect(netProceeds({ salePrice: 12.35, shipping: 0, supplies: 0, platform: 'discogs', feeSchedule: FLAT_10 })).toBe(11.11);
  });

  it('a zero sale with zero costs nets zero', () => {
    expect(netProceeds({ salePrice: 0, shipping: 0, supplies: 0, platform: 'discogs', feeSchedule: FLAT_10 })).toBe(0);
  });

  it.each([
    ['negative sale price', { salePrice: -1 }],
    ['negative shipping', { shipping: -1 }],
    ['negative supplies', { supplies: -0.01 }],
    ['NaN sale price', { salePrice: Number.NaN }],
    ['infinite shipping', { shipping: Number.POSITIVE_INFINITY }],
  ])('rejects %s', (_label, override) => {
    expect(() => netProceeds({ ...base, salePrice: 50, ...override })).toThrow(RangeError);
  });

  describe('against the real (placeholder) tables', () => {
    it('Discogs: selling fee + processing % + fixed', () => {
      const p = 40;
      const expected =
        p -
        Math.round(p * PLACEHOLDER_DISCOGS_SELLING_FEE_RATE * 100) / 100 -
        Math.round(p * PLACEHOLDER_DISCOGS_PAYMENT_RATE * 100) / 100 -
        PLACEHOLDER_DISCOGS_PAYMENT_FIXED -
        6;
      expect(netProceeds({ ...base, salePrice: p, platform: 'discogs' })).toBeCloseTo(expected, 10);
    });

    it('Discogs: selling fee stops growing at the cap', () => {
      const atCap = PLACEHOLDER_DISCOGS_SELLING_FEE_CAP / PLACEHOLDER_DISCOGS_SELLING_FEE_RATE;
      const lines = feeLines({ salePrice: atCap * 2, platform: 'discogs' });
      expect(lines.find((l) => l.key === 'discogs-selling-fee')?.amount).toBe(PLACEHOLDER_DISCOGS_SELLING_FEE_CAP);
    });

    it('eBay: per-order fee switches at the threshold', () => {
      const t = PLACEHOLDER_EBAY_PER_ORDER_FEE_THRESHOLD;
      const fixedAt = (p: number) => feeLines({ salePrice: p, platform: 'ebay' }).find((l) => l.key === 'ebay-per-order-fee')?.amount;
      expect(fixedAt(t)).toBe(PLACEHOLDER_EBAY_PER_ORDER_FEE_SMALL);
      expect(fixedAt(t + 0.01)).toBe(PLACEHOLDER_EBAY_PER_ORDER_FEE_LARGE);
    });

    it('eBay: final value fee drops to the band-2 rate above the band-1 limit', () => {
      const limit = PLACEHOLDER_EBAY_FVF_BAND_1_LIMIT;
      const fvf = feeLines({ salePrice: limit + 1000, platform: 'ebay' }).find((l) => l.key === 'ebay-final-value-fee')?.amount;
      const expected = limit * PLACEHOLDER_EBAY_FVF_RATE_BAND_1 + 1000 * PLACEHOLDER_EBAY_FVF_RATE_BAND_2;
      expect(fvf).toBeCloseTo(expected, 2);
    });

    it('the platform key picks the right table', () => {
      expect(feeLines({ salePrice: 30, platform: 'discogs' }).map((l) => l.key)).toEqual(
        DISCOGS_FEES.components.map((c) => c.key),
      );
      expect(feeLines({ salePrice: 30, platform: 'ebay' }).map((l) => l.key)).toEqual(
        EBAY_FEES.components.map((c) => c.key),
      );
    });
  });
});

describe('saleBreakdown (waterfall)', () => {
  it('lines sum from gross to net', () => {
    const b = saleBreakdown({ ...base, salePrice: 200, shippingCharged: 4, feeSchedule: BANDED });
    const feeTotal = b.fees.reduce((s, l) => s + l.amount, 0);
    expect(b.gross).toBe(204);
    expect(b.net).toBeCloseTo(b.gross - feeTotal - b.shipping - b.supplies, 10);
    expect(b.net).toBe(netProceeds({ ...base, salePrice: 200, shippingCharged: 4, feeSchedule: BANDED }));
  });

  it('carries source and verification status on each fee line', () => {
    const b = saleBreakdown({ ...base, salePrice: 30, platform: 'ebay' });
    for (const l of b.fees) {
      expect(l.source).toMatch(/^https:\/\//);
      expect(l.verified).toBe(false);
    }
  });
});

describe('breakEvenPrice', () => {
  it('solves the flat-rate case exactly, rounding up to the cent', () => {
    // need 0.9P - 6 >= 20  ->  P >= 28.888… -> 28.89
    const p = breakEvenPrice({ cost: 20, ...base, feeSchedule: FLAT_10 });
    expect(p).toBe(28.89);
    expect(netProceeds({ ...base, salePrice: p, feeSchedule: FLAT_10 })).toBeGreaterThanOrEqual(20);
    expect(netProceeds({ ...base, salePrice: p - 0.01, feeSchedule: FLAT_10 })).toBeLessThan(20);
  });

  it('handles zero shipping', () => {
    // 0.9P - 1 >= 20 -> P >= 23.333…, but per-line fee rounding means 23.33
    // already clears: fee 2.333 -> 2.33, net 23.33 - 2.33 - 1 = 20.00.
    expect(breakEvenPrice({ cost: 20, shipping: 0, supplies: 1, platform: 'discogs', feeSchedule: FLAT_10 })).toBe(23.33);
  });

  it('handles zero cost (a free record still has to cover shipping)', () => {
    // 0.9P >= 6 -> 6.666… -> 6.67
    expect(breakEvenPrice({ cost: 0, ...base, feeSchedule: FLAT_10 })).toBe(6.67);
  });

  it('returns 0 when there is nothing to recover', () => {
    expect(breakEvenPrice({ cost: 0, shipping: 0, supplies: 0, platform: 'discogs', feeSchedule: FLAT_10 })).toBe(0);
  });

  it('solves across a marginal band boundary', () => {
    // Above $100: net = 100 - 10 + 0.95(P-100) - 2 - 6 = 0.95P - 13
    // cost 120 -> 0.95P >= 133 -> P >= 140
    const p = breakEvenPrice({ cost: 120, ...base, feeSchedule: BANDED });
    expect(p).toBe(140);
    expect(netProceeds({ ...base, salePrice: p, feeSchedule: BANDED })).toBeGreaterThanOrEqual(120);
    expect(netProceeds({ ...base, salePrice: p - 0.01, feeSchedule: BANDED })).toBeLessThan(120);
  });

  it('solves inside the lower band', () => {
    // 0.9P - 1 - 6 >= 30 -> P >= 41.111…; fee 4.111 rounds to 4.11 so 41.11
    // nets exactly 30.00 (still under $50, small fixed fee)
    expect(breakEvenPrice({ cost: 30, ...base, feeSchedule: BANDED })).toBe(41.11);
  });

  it('returns the price above which you ALWAYS profit when a fixed-fee step makes net non-monotonic', () => {
    // STEP: net = 0.9P - 1 (P <= 50), 0.9P - 6 (P > 50). Cost 43.
    // 48.89 clears 43, but 50.01 does not — so 48.89 is not a safe break-even.
    // Safe answer: 0.9P - 6 >= 43 -> P >= 54.444…; fee rounding -> 54.44
    const input = { cost: 43, shipping: 0, supplies: 0, platform: 'ebay' as const, feeSchedule: STEP };
    expect(netProceeds({ ...input, salePrice: 48.89 })).toBeGreaterThanOrEqual(43);
    expect(netProceeds({ ...input, salePrice: 50.01 })).toBeLessThan(43);
    expect(breakEvenPrice(input)).toBe(54.44);
  });

  it('accounts for a fee cap', () => {
    // Over $50 the fee is a flat $5: P - 5 - 6 >= 100 -> 111
    expect(breakEvenPrice({ cost: 100, ...base, feeSchedule: CAPPED })).toBe(111);
  });

  it('subtracts shipping charged to the buyer from the required item price', () => {
    // 0.9(P + 6) - 6 >= 20 -> P >= 22.888… -> 22.89
    expect(breakEvenPrice({ cost: 20, ...base, shippingCharged: 6, feeSchedule: FLAT_10 })).toBe(22.89);
  });

  it('round-trips with netProceeds on the real tables across a range of costs', () => {
    for (const platform of ['discogs', 'ebay'] as const) {
      for (const cost of [0, 5, 9.99, 24.98, 35, 60, 149.5, 900, 8000]) {
        const input = { cost, shipping: 5.5, supplies: 1.25, platform };
        const p = breakEvenPrice(input);
        expect(netProceeds({ ...input, salePrice: p })).toBeGreaterThanOrEqual(cost);
        if (p > 0) expect(netProceeds({ ...input, salePrice: p - 0.01 })).toBeLessThan(cost);
      }
    }
  });

  it('rejects negative cost', () => {
    expect(() => breakEvenPrice({ cost: -1, ...base })).toThrow(RangeError);
  });
});

describe('flipOutcome', () => {
  it('computes net and margin at both ends of the predicted range', () => {
    const o = flipOutcome({ cost: 30, predictedLow: 50, predictedHigh: 80, ...base, feeSchedule: FLAT_10 });
    expect(o.netLow).toBe(39); // 50 - 5 - 6
    expect(o.netHigh).toBe(66); // 80 - 8 - 6
    expect(o.marginLow).toBe(9);
    expect(o.marginHigh).toBe(36);
    expect(o.roiLow).toBeCloseTo(0.3, 10);
    expect(o.roiHigh).toBeCloseTo(1.2, 10);
  });

  it('reports a loss at both ends when the whole range is below cost', () => {
    const o = flipOutcome({ cost: 40, predictedLow: 25, predictedHigh: 35, ...base, feeSchedule: FLAT_10 });
    expect(o.marginLow).toBe(-40 + 25 - 2.5 - 6);
    expect(o.marginHigh).toBeLessThan(0);
  });

  it('straddles zero when break-even is inside the range', () => {
    const o = flipOutcome({ cost: 30, predictedLow: 30, predictedHigh: 60, ...base, feeSchedule: FLAT_10 });
    expect(o.marginLow).toBeLessThan(0);
    expect(o.marginHigh).toBeGreaterThan(0);
  });

  it('handles zero shipping', () => {
    const o = flipOutcome({ cost: 30, predictedLow: 50, predictedHigh: 50, shipping: 0, supplies: 0, platform: 'discogs', feeSchedule: FLAT_10 });
    expect(o.netLow).toBe(45);
    expect(o.netHigh).toBe(45);
    expect(o.marginLow).toBe(15);
  });

  it('applies price-banded fees differently at each end', () => {
    const o = flipOutcome({ cost: 50, predictedLow: 40, predictedHigh: 300, ...base, feeSchedule: BANDED });
    expect(o.netLow).toBe(40 - 4 - 1 - 6);
    expect(o.netHigh).toBe(300 - (10 + 10) - 2 - 6);
  });

  it('roi is null when cost is zero', () => {
    const o = flipOutcome({ cost: 0, predictedLow: 10, predictedHigh: 20, ...base, feeSchedule: FLAT_10 });
    expect(o.roiLow).toBeNull();
    expect(o.roiHigh).toBeNull();
  });

  it('rejects an inverted range', () => {
    expect(() => flipOutcome({ cost: 30, predictedLow: 80, predictedHigh: 50, ...base })).toThrow(RangeError);
  });
});

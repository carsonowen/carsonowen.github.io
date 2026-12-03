/**
 * Platform fee schedules — the ONLY place fee rates live.
 *
 * Rules for this file:
 *  - No percentage or fixed fee may appear anywhere else in the codebase.
 *  - Every rate is a named constant. Constants prefixed `PLACEHOLDER_` are
 *    last-known values that have NOT been checked against the platform's
 *    current published schedule. They are good enough for a prototype and not
 *    good enough to put money behind.
 *  - Every fee component carries a `source` URL and `verified` flag. Flip
 *    `verified` to true (and set `verifiedOn`) only after reading the source.
 *
 * Modelling notes:
 *  - `percent` components are marginal bands: each band's rate applies only to
 *    the slice of the fee base that falls inside it (like tax brackets), with an
 *    optional per-order cap on the component.
 *  - `fixed` components pick ONE flat amount per order by which band the fee
 *    base falls in (inclusive upper bounds).
 *  - The fee base is item price + shipping charged to the buyer. Sales tax is
 *    NOT modelled (see TODO on eBay).
 */

import type { Platform } from '../types';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PercentBand {
  /** Inclusive upper bound of this band in dollars; null = no upper bound. */
  readonly upTo: number | null;
  /** Marginal rate applied to the slice of the base inside this band. */
  readonly rate: number;
}

export interface FixedBand {
  /** Inclusive upper bound in dollars; null = no upper bound. */
  readonly upTo: number | null;
  readonly amount: number;
}

interface FeeComponentBase {
  /** Stable key, used in breakdowns and tests. */
  readonly key: string;
  /** Human label for the waterfall. */
  readonly label: string;
  /** Where the rate comes from. */
  readonly source: string;
  /** False until someone has checked `source` and confirmed the numbers. */
  readonly verified: boolean;
}

export interface PercentFeeComponent extends FeeComponentBase {
  readonly kind: 'percent';
  readonly bands: readonly PercentBand[];
  /** Per-order cap on this component; null = uncapped. */
  readonly maxFee: number | null;
}

export interface FixedFeeComponent extends FeeComponentBase {
  readonly kind: 'fixed';
  readonly bands: readonly FixedBand[];
}

export type FeeComponent = PercentFeeComponent | FixedFeeComponent;

export interface FeeSchedule {
  readonly platform: Platform;
  readonly displayName: string;
  /** ISO date someone last verified the whole table; null = never. */
  readonly verifiedOn: string | null;
  readonly components: readonly FeeComponent[];
}

// ---------------------------------------------------------------------------
// Discogs
// ---------------------------------------------------------------------------

// TODO(verify): confirm against Discogs' current published selling fee.
// Last-known: 9% of the order total (item + shipping), capped per item.
export const PLACEHOLDER_DISCOGS_SELLING_FEE_RATE = 0.09;
// TODO(verify): confirm the per-item selling-fee cap still exists and its value.
export const PLACEHOLDER_DISCOGS_SELLING_FEE_CAP = 2000;

// TODO(verify): Discogs Payments processing for US sellers. Varies by seller
// country and currency; last-known US figure.
export const PLACEHOLDER_DISCOGS_PAYMENT_RATE = 0.029;
// TODO(verify): fixed per-transaction part of Discogs Payments processing.
export const PLACEHOLDER_DISCOGS_PAYMENT_FIXED = 0.3;

const DISCOGS_FEES_SOURCE =
  'https://support.discogs.com/hc/en-us/articles/360007331774-What-Are-The-Fees-For-Selling-On-Discogs-';

export const DISCOGS_FEES: FeeSchedule = {
  platform: 'discogs',
  displayName: 'Discogs',
  verifiedOn: null,
  components: [
    {
      kind: 'percent',
      key: 'discogs-selling-fee',
      label: 'Discogs selling fee',
      // TODO(verify): rate and cap against DISCOGS_FEES_SOURCE.
      source: DISCOGS_FEES_SOURCE,
      verified: false,
      bands: [{ upTo: null, rate: PLACEHOLDER_DISCOGS_SELLING_FEE_RATE }],
      maxFee: PLACEHOLDER_DISCOGS_SELLING_FEE_CAP,
    },
    {
      kind: 'percent',
      key: 'discogs-payment-processing',
      label: 'Discogs Payments processing',
      // TODO(verify): processing rate against DISCOGS_FEES_SOURCE.
      source: DISCOGS_FEES_SOURCE,
      verified: false,
      bands: [{ upTo: null, rate: PLACEHOLDER_DISCOGS_PAYMENT_RATE }],
      maxFee: null,
    },
    {
      kind: 'fixed',
      key: 'discogs-payment-fixed',
      label: 'Discogs Payments per-transaction',
      // TODO(verify): fixed amount against DISCOGS_FEES_SOURCE.
      source: DISCOGS_FEES_SOURCE,
      verified: false,
      bands: [{ upTo: null, amount: PLACEHOLDER_DISCOGS_PAYMENT_FIXED }],
    },
  ],
};

// ---------------------------------------------------------------------------
// eBay (Music > Vinyl Records, managed payments, no store subscription)
// ---------------------------------------------------------------------------

// TODO(verify): final value fee for the Vinyl Records category, band 1.
export const PLACEHOLDER_EBAY_FVF_RATE_BAND_1 = 0.136;
// TODO(verify): the upper bound of band 1 for this category.
export const PLACEHOLDER_EBAY_FVF_BAND_1_LIMIT = 7500;
// TODO(verify): final value fee on the portion above band 1.
export const PLACEHOLDER_EBAY_FVF_RATE_BAND_2 = 0.0235;

// TODO(verify): per-order fixed fee for orders at or under the threshold.
export const PLACEHOLDER_EBAY_PER_ORDER_FEE_SMALL = 0.3;
// TODO(verify): per-order fixed fee for orders over the threshold.
export const PLACEHOLDER_EBAY_PER_ORDER_FEE_LARGE = 0.4;
// TODO(verify): the order total that switches between the two fixed fees.
export const PLACEHOLDER_EBAY_PER_ORDER_FEE_THRESHOLD = 10;

const EBAY_FEES_SOURCE =
  'https://www.ebay.com/help/selling/fees-credits-invoices/selling-fees?id=4822';

export const EBAY_FEES: FeeSchedule = {
  platform: 'ebay',
  displayName: 'eBay',
  verifiedOn: null,
  components: [
    {
      kind: 'percent',
      key: 'ebay-final-value-fee',
      label: 'eBay final value fee',
      // TODO(verify): rates and band limit against EBAY_FEES_SOURCE.
      // TODO(model): eBay charges FVF on the total INCLUDING sales tax; tax is
      // not modelled here, so real fees will run slightly higher.
      source: EBAY_FEES_SOURCE,
      verified: false,
      bands: [
        { upTo: PLACEHOLDER_EBAY_FVF_BAND_1_LIMIT, rate: PLACEHOLDER_EBAY_FVF_RATE_BAND_1 },
        { upTo: null, rate: PLACEHOLDER_EBAY_FVF_RATE_BAND_2 },
      ],
      maxFee: null,
    },
    {
      kind: 'fixed',
      key: 'ebay-per-order-fee',
      label: 'eBay per-order fee',
      // TODO(verify): amounts and threshold against EBAY_FEES_SOURCE.
      source: EBAY_FEES_SOURCE,
      verified: false,
      bands: [
        { upTo: PLACEHOLDER_EBAY_PER_ORDER_FEE_THRESHOLD, amount: PLACEHOLDER_EBAY_PER_ORDER_FEE_SMALL },
        { upTo: null, amount: PLACEHOLDER_EBAY_PER_ORDER_FEE_LARGE },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------

export const FEE_SCHEDULES: Readonly<Record<Platform, FeeSchedule>> = {
  discogs: DISCOGS_FEES,
  ebay: EBAY_FEES,
};

/** True when any component of the schedule is still unverified. */
export function hasUnverifiedRates(schedule: FeeSchedule): boolean {
  return schedule.verifiedOn === null || schedule.components.some((c) => !c.verified);
}

/**
 * Structural checks every schedule must pass. Returns a list of problems
 * (empty = valid). Run over every table in the test suite.
 */
export function validateSchedule(schedule: FeeSchedule): string[] {
  const problems: string[] = [];
  for (const c of schedule.components) {
    const where = `${schedule.platform}/${c.key}`;
    if (!/^https:\/\//.test(c.source)) problems.push(`${where}: source must be an https URL`);
    if (c.bands.length === 0) problems.push(`${where}: has no bands`);
    let prev = 0;
    c.bands.forEach((b, i) => {
      const last = i === c.bands.length - 1;
      if (last && b.upTo !== null) problems.push(`${where}: last band must be unbounded`);
      if (!last && b.upTo === null) problems.push(`${where}: only the last band may be unbounded`);
      if (b.upTo !== null) {
        if (b.upTo <= prev) problems.push(`${where}: band limits must strictly increase`);
        prev = b.upTo;
      }
      if (c.kind === 'percent') {
        const rate = (b as PercentBand).rate;
        if (!(rate >= 0 && rate < 1)) problems.push(`${where}: rate must be in [0, 1)`);
      } else {
        const amount = (b as FixedBand).amount;
        if (!(amount >= 0)) problems.push(`${where}: fixed amount must be >= 0`);
      }
    });
    if (c.kind === 'percent' && c.maxFee !== null && !(c.maxFee > 0)) {
      problems.push(`${where}: maxFee must be positive or null`);
    }
  }
  const maxMarginal = schedule.components
    .filter((c): c is PercentFeeComponent => c.kind === 'percent')
    .reduce((sum, c) => sum + Math.max(...c.bands.map((b) => b.rate)), 0);
  if (maxMarginal >= 1) problems.push(`${schedule.platform}: combined marginal rate must be < 100%`);
  return problems;
}

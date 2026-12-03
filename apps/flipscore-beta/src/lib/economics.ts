/**
 * Flip economics — pure, dependency-free functions.
 *
 * This is the code meant to survive into production. It knows nothing about
 * React, the repository, or mock data. Every rate it uses comes from a
 * FeeSchedule (see feeSchedules.ts); nothing here hardcodes a fee.
 *
 * Conventions:
 *  - All money is US dollars as `number`.
 *  - Each fee line is rounded to the cent (half away from zero), the way
 *    platforms invoice. Net figures are the sum of rounded lines.
 *  - `shipping` is the postage the SELLER pays for the label.
 *  - `supplies` is the per-order cost of mailer, stiffeners, tape.
 *  - `shippingCharged` (optional, default 0) is what the BUYER pays for
 *    shipping. It is revenue, and platforms charge their fees on it too.
 *  - `cost` is the all-in acquisition cost (price + tax + inbound shipping).
 */

import type { Platform } from '../types';
import {
  FEE_SCHEDULES,
  hasUnverifiedRates,
  type FeeComponent,
  type FeeSchedule,
  type FixedBand,
  type PercentBand,
} from './feeSchedules';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

interface ScheduleSelection {
  platform: Platform;
  /** Override the platform's table (tests, what-if scenarios). */
  feeSchedule?: FeeSchedule;
}

export interface FeeInput extends ScheduleSelection {
  salePrice: number;
  shippingCharged?: number;
}

export interface SaleInput extends FeeInput {
  shipping: number;
  supplies: number;
}

export interface BreakEvenInput extends ScheduleSelection {
  cost: number;
  shipping: number;
  supplies: number;
  shippingCharged?: number;
}

export interface FlipInput extends ScheduleSelection {
  cost: number;
  predictedLow: number;
  predictedHigh: number;
  shipping: number;
  supplies: number;
  shippingCharged?: number;
}

export interface FeeLine {
  key: string;
  label: string;
  amount: number;
  source: string;
  verified: boolean;
}

export interface SaleBreakdown {
  /** salePrice + shippingCharged. */
  gross: number;
  fees: FeeLine[];
  shipping: number;
  supplies: number;
  net: number;
}

export interface FlipOutcome {
  /** Net proceeds if it sells at predictedLow / predictedHigh. */
  netLow: number;
  netHigh: number;
  /** Profit in dollars (net proceeds minus cost) at each end. */
  marginLow: number;
  marginHigh: number;
  /** Profit as a fraction of cost; null when cost is 0. */
  roiLow: number | null;
  roiHigh: number | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Round to the cent, half away from zero, immune to binary float noise. */
export function roundCents(x: number): number {
  const cents = Number((Math.abs(x) * 100).toPrecision(12));
  const r = (Math.sign(x) * Math.round(cents)) / 100;
  return r === 0 ? 0 : r; // normalise -0
}

function assertMoney(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite, non-negative number (got ${value})`);
  }
}

function resolveSchedule(sel: ScheduleSelection): FeeSchedule {
  const schedule = sel.feeSchedule ?? FEE_SCHEDULES[sel.platform];
  if (!schedule) throw new RangeError(`no fee schedule for platform "${sel.platform}"`);
  return schedule;
}

function percentFeeExact(base: number, bands: readonly PercentBand[], maxFee: number | null): number {
  let fee = 0;
  let floor = 0;
  for (const band of bands) {
    const ceiling = band.upTo ?? Number.POSITIVE_INFINITY;
    if (base > floor) fee += (Math.min(base, ceiling) - floor) * band.rate;
    if (base <= ceiling) break;
    floor = ceiling;
  }
  return maxFee === null ? fee : Math.min(fee, maxFee);
}

function fixedFee(base: number, bands: readonly FixedBand[]): number {
  for (const band of bands) {
    if (band.upTo === null || base <= band.upTo) return band.amount;
  }
  // validateSchedule guarantees an unbounded last band; be defensive anyway.
  return bands[bands.length - 1]?.amount ?? 0;
}

function componentFeeExact(c: FeeComponent, base: number): number {
  return c.kind === 'percent' ? percentFeeExact(base, c.bands, c.maxFee) : fixedFee(base, c.bands);
}

/** Fee-base values where some component's formula changes. */
function feeBreakpoints(schedule: FeeSchedule): number[] {
  const points: number[] = [];
  for (const c of schedule.components) {
    for (const b of c.bands) if (b.upTo !== null) points.push(b.upTo);
    if (c.kind === 'percent' && c.maxFee !== null) {
      // Walk the bands to find the base at which the cap starts binding.
      let floor = 0;
      let acc = 0;
      for (const b of c.bands) {
        const ceiling = b.upTo ?? Number.POSITIVE_INFINITY;
        const bandFee = (ceiling - floor) * b.rate;
        if (acc + bandFee >= c.maxFee) {
          if (b.rate > 0) points.push(floor + (c.maxFee - acc) / b.rate);
          break;
        }
        acc += bandFee;
        floor = ceiling;
      }
    }
  }
  return points;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Each platform fee for a sale, rounded to the cent, in schedule order. */
export function feeLines(input: FeeInput): FeeLine[] {
  const { salePrice, shippingCharged = 0 } = input;
  assertMoney('salePrice', salePrice);
  assertMoney('shippingCharged', shippingCharged);
  const schedule = resolveSchedule(input);
  const base = salePrice + shippingCharged;
  return schedule.components.map((c) => ({
    key: c.key,
    label: c.label,
    amount: roundCents(componentFeeExact(c, base)),
    source: c.source,
    verified: c.verified,
  }));
}

/** Line-by-line breakdown from gross received to net proceeds. */
export function saleBreakdown(input: SaleInput): SaleBreakdown {
  const { salePrice, shipping, supplies, shippingCharged = 0 } = input;
  assertMoney('shipping', shipping);
  assertMoney('supplies', supplies);
  const fees = feeLines(input);
  const gross = roundCents(salePrice + shippingCharged);
  const feeTotal = fees.reduce((sum, l) => sum + l.amount, 0);
  return {
    gross,
    fees,
    shipping,
    supplies,
    net: roundCents(gross - feeTotal - shipping - supplies),
  };
}

/** What lands in your account after platform fees, postage and supplies. */
export function netProceeds(input: SaleInput): number {
  return saleBreakdown(input).net;
}

/**
 * The lowest sale price (to the cent) at and above which net proceeds always
 * cover `cost`.
 *
 * "Always" matters: a per-order fixed fee that steps up at a price threshold
 * makes net proceeds dip just above the threshold, so the first price that
 * clears cost is not necessarily safe. This returns the safe one.
 */
export function breakEvenPrice(input: BreakEvenInput): number {
  const { cost, shipping, supplies, shippingCharged = 0 } = input;
  assertMoney('cost', cost);
  assertMoney('shipping', shipping);
  assertMoney('supplies', supplies);
  assertMoney('shippingCharged', shippingCharged);
  const schedule = resolveSchedule(input);

  const net = (salePrice: number) =>
    netProceeds({ salePrice, shipping, supplies, shippingCharged, platform: input.platform, feeSchedule: schedule });

  // Unrounded net, as a function of sale price. Piecewise linear between
  // breakpoints, increasing within each piece (combined marginal rate < 1),
  // and can only jump DOWN at a breakpoint (a fixed fee stepping up).
  const exactNet = (p: number) => {
    const b = p + shippingCharged;
    const fees = schedule.components.reduce((s, c) => s + componentFeeExact(c, b), 0);
    return b - fees - shipping - supplies;
  };

  const edges = [
    0,
    ...[...new Set(feeBreakpoints(schedule).map((bp) => bp - shippingCharged))]
      .filter((p) => p > 0)
      .sort((a, b) => a - b),
    Number.POSITIVE_INFINITY,
  ];

  // Walk pieces right-to-left. The answer lies in the right-most piece that
  // does not clear cost along its whole length.
  let candidate = 0;
  for (let i = edges.length - 2; i >= 0; i--) {
    const lo = edges[i]!;
    const hi = edges[i + 1]!;
    // Two interior points define the line on (lo, hi].
    const span = Number.isFinite(hi) ? hi - lo : 2;
    const p1 = lo + span / 3;
    const p2 = lo + (2 * span) / 3;
    const slope = (exactNet(p2) - exactNet(p1)) / (p2 - p1);
    const atLo = exactNet(p1) - slope * (p1 - lo); // right-hand limit at lo
    if (atLo >= cost) continue; // whole piece clears cost; keep walking left
    candidate = slope > 0 ? p1 + (cost - exactNet(p1)) / slope : hi;
    break;
  }

  // Snap to cents against the real (rounded) net: round up, then let per-line
  // rounding pull it down a cent or two if it legitimately can.
  let price = Math.max(0, roundCents(Math.ceil(Number((candidate * 100).toPrecision(12))) / 100));
  for (let guard = 0; net(price) < cost && guard < 1000; guard++) price = roundCents(price + 0.01);
  for (let guard = 0; price > 0 && net(roundCents(price - 0.01)) >= cost && guard < 5; guard++) {
    price = roundCents(price - 0.01);
  }
  return price;
}

/** Net proceeds and profit at both ends of a predicted price range. */
export function flipOutcome(input: FlipInput): FlipOutcome {
  const { cost, predictedLow, predictedHigh, ...sale } = input;
  assertMoney('cost', cost);
  assertMoney('predictedLow', predictedLow);
  assertMoney('predictedHigh', predictedHigh);
  if (predictedLow > predictedHigh) {
    throw new RangeError(`predictedLow (${predictedLow}) exceeds predictedHigh (${predictedHigh})`);
  }
  const netLow = netProceeds({ ...sale, salePrice: predictedLow });
  const netHigh = netProceeds({ ...sale, salePrice: predictedHigh });
  const marginLow = roundCents(netLow - cost);
  const marginHigh = roundCents(netHigh - cost);
  return {
    netLow,
    netHigh,
    marginLow,
    marginHigh,
    roiLow: cost === 0 ? null : marginLow / cost,
    roiHigh: cost === 0 ? null : marginHigh / cost,
  };
}

/** True while any platform's fee table still contains unverified rates. */
export function feeRatesUnverified(): boolean {
  return Object.values(FEE_SCHEDULES).some(hasUnverifiedRates);
}

/**
 * Derived figures the screens show. Pure functions over domain types + the
 * economics module. No React, no repository, no mock imports.
 */

import type { Confidence, Drop, FlipScore, InventoryLot, LotStatus, Platform, Prediction, Valuation } from '../types';
import { DEFAULT_COST_ASSUMPTIONS, costBasisForRetail, type CostAssumptions } from './assumptions';
import { breakEvenPrice, flipOutcome, netProceeds, roundCents, saleBreakdown, type FlipOutcome, type SaleBreakdown } from './economics';
import { lotStatus, remainingQuantity, soldQuantity } from './lots';

export const STALE_DAYS = 60;
const DAY = 86_400_000;

export const daysBetween = (fromIso: string, to: Date | string) =>
  Math.floor(((typeof to === 'string' ? Date.parse(to) : to.getTime()) - Date.parse(fromIso)) / DAY);

// ---------------------------------------------------------------------------
// Drops
// ---------------------------------------------------------------------------

export interface DropEconomics {
  platform: Platform;
  quantity: number;
  /** Cost per copy, with inbound shipping split across `quantity`. */
  costBasis: number;
  breakEven: number;
  /** Per copy. */
  outcome: FlipOutcome;
  compSalesAboveBreakEven: number;
  compSalesTotal: number;
}

/** Economics of buying `quantity` copies of a drop. Figures are per copy. */
export function dropEconomics(
  sd: { drop: Drop; score: FlipScore },
  platform: Platform = sd.score.scoredFor,
  quantity = 1,
  a: CostAssumptions = DEFAULT_COST_ASSUMPTIONS,
): DropEconomics {
  const costBasis = costBasisForRetail(sd.drop.retailPrice, quantity, a);
  const shared = { shipping: a.outboundPostage, supplies: a.supplies, platform };
  const breakEven = breakEvenPrice({ cost: costBasis, ...shared });
  const sales = sd.score.comparables.flatMap((c) => c.sales);
  return {
    platform,
    quantity,
    costBasis,
    breakEven,
    outcome: flipOutcome({ cost: costBasis, predictedLow: sd.score.predictedLow, predictedHigh: sd.score.predictedHigh, ...shared }),
    compSalesAboveBreakEven: sales.filter((s) => s.price >= breakEven).length,
    compSalesTotal: sales.length,
  };
}

export interface WaterfallCase {
  salePrice: number;
  breakdown: SaleBreakdown;
  costBasis: number;
  profit: number;
}

export function waterfallCase(
  salePrice: number,
  costBasis: number,
  platform: Platform,
  a: CostAssumptions = DEFAULT_COST_ASSUMPTIONS,
): WaterfallCase {
  const breakdown = saleBreakdown({ salePrice, shipping: a.outboundPostage, supplies: a.supplies, platform });
  return { salePrice, breakdown, costBasis, profit: roundCents(breakdown.net - costBasis) };
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

export interface LotMetrics {
  status: LotStatus;
  remaining: number;
  sold: number;
  /** Days since purchase; for a fully sold lot, days until its last sale. */
  daysHeld: number;
  /** Copies left and held longer than STALE_DAYS. */
  stale: boolean;
  totalCost: number;
  remainingCost: number;
  /** Profit range on the copies left if sold today at the valuation's low/high. */
  unrealizedLow: number | null;
  unrealizedHigh: number | null;
  /** Profit on copies already sold (each assumed to ship as its own order). */
  realizedNet: number;
  /** Average sale price per copy sold, null if none. */
  avgSalePrice: number | null;
}

export function lotMetrics(
  lot: InventoryLot,
  valuation: Valuation | undefined,
  asOf: Date,
  a: CostAssumptions = DEFAULT_COST_ASSUMPTIONS,
): LotMetrics {
  const remaining = remainingQuantity(lot);
  const sold = soldQuantity(lot);
  const status = lotStatus(lot);
  const realizedNet = roundCents(
    lot.sales.reduce((sum, s) => {
      const net = netProceeds({
        salePrice: s.unitPrice, shippingCharged: s.shippingChargedPerUnit, shipping: a.outboundPostage,
        supplies: a.supplies, platform: s.platform,
      });
      return sum + (net - lot.unitCost) * s.quantity;
    }, 0),
  );
  const lastSale = lot.sales.reduce<string | null>((m, s) => (m === null || s.date > m ? s.date : m), null);
  const daysHeld = daysBetween(lot.purchaseDate, status === 'sold' && lastSale ? lastSale : asOf);
  const o =
    valuation && remaining > 0
      ? flipOutcome({
          cost: lot.unitCost, predictedLow: valuation.low, predictedHigh: valuation.high,
          shipping: a.outboundPostage, supplies: a.supplies, platform: lot.platform,
        })
      : null;
  return {
    status,
    remaining,
    sold,
    daysHeld,
    stale: remaining > 0 && daysHeld > STALE_DAYS,
    totalCost: roundCents(lot.unitCost * lot.quantity),
    remainingCost: roundCents(lot.unitCost * remaining),
    unrealizedLow: o ? roundCents(o.marginLow * remaining) : null,
    unrealizedHigh: o ? roundCents(o.marginHigh * remaining) : null,
    realizedNet,
    avgSalePrice: sold ? roundCents(lot.sales.reduce((s, x) => s + x.unitPrice * x.quantity, 0) / sold) : null,
  };
}

// ---------------------------------------------------------------------------
// Track record
// ---------------------------------------------------------------------------

/** The model "calls" profit when it says >= 50%. */
export const CALL_THRESHOLD = 0.5;

/**
 * Re-scoring a drop logs a new prediction and keeps the old one. For stats,
 * each drop counts once, via its latest prediction. Predictions without a
 * drop (e.g. imported history) each count.
 */
export function effectivePredictions(preds: readonly Prediction[]): Prediction[] {
  const latest = new Map<string, Prediction>();
  const loose: Prediction[] = [];
  for (const p of preds) {
    if (!p.dropId) loose.push(p);
    else {
      const cur = latest.get(p.dropId);
      if (!cur || p.predictedAt > cur.predictedAt) latest.set(p.dropId, p);
    }
  }
  return [...latest.values(), ...loose].sort((x, y) => y.predictedAt.localeCompare(x.predictedAt));
}

export const calledProfit = (p: Prediction) => p.score.probabilityOfProfit >= CALL_THRESHOLD;

/** Did the directional call match the outcome? null while pending. */
export function isHit(p: Prediction): boolean | null {
  return p.outcome ? calledProfit(p) === p.outcome.profited : null;
}

/** Did the actual sale price land inside the stated range? null while pending. */
export function inRange(p: Prediction): boolean | null {
  if (!p.outcome) return null;
  return p.outcome.salePrice >= p.score.predictedLow && p.outcome.salePrice <= p.score.predictedHigh;
}

/** Wilson score interval for a binomial proportion. */
export function wilson(successes: number, n: number, z = 1.96): { lo: number; hi: number } {
  if (n === 0) return { lo: 0, hi: 1 };
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

export interface CalibrationBucket {
  lo: number;
  hi: number;
  n: number;
  profited: number;
  /** Mean stated probability in the bucket (null when empty). */
  meanPredicted: number | null;
  /** Fraction that actually profited (null when empty). */
  observed: number | null;
  ci: { lo: number; hi: number } | null;
}

export function calibration(preds: readonly Prediction[], buckets = 5): CalibrationBucket[] {
  const resolved = preds.filter((p) => p.outcome);
  return Array.from({ length: buckets }, (_, i) => {
    const lo = i / buckets;
    const hi = (i + 1) / buckets;
    const last = i === buckets - 1;
    const inB = resolved.filter((p) => {
      const x = p.score.probabilityOfProfit;
      return x >= lo && (last ? x <= hi : x < hi);
    });
    const profited = inB.filter((p) => p.outcome!.profited).length;
    return {
      lo,
      hi,
      n: inB.length,
      profited,
      meanPredicted: inB.length ? inB.reduce((s, p) => s + p.score.probabilityOfProfit, 0) / inB.length : null,
      observed: inB.length ? profited / inB.length : null,
      ci: inB.length ? wilson(profited, inB.length) : null,
    };
  });
}

export interface GroupStats {
  n: number;
  hits: number;
  hitRate: number | null;
  covered: number;
  coverage: number | null;
}

function groupStats(resolved: readonly Prediction[]): GroupStats {
  const hits = resolved.filter((p) => isHit(p)).length;
  const covered = resolved.filter((p) => inRange(p)).length;
  const n = resolved.length;
  return { n, hits, hitRate: n ? hits / n : null, covered, coverage: n ? covered / n : null };
}

export interface TrackSummary extends GroupStats {
  total: number;
  pending: number;
  /** Mean squared error of probabilityOfProfit vs outcome (lower is better). */
  brier: number | null;
  /** Brier score of always predicting the observed base rate. */
  brierBaseline: number | null;
  baseRate: number | null;
  /** Realised profit from the user's own sales. */
  realizedNet: number;
  ownSales: number;
  /** Hypothetical: profit had you bought every drop the model called (>= 50%). */
  followNet: number;
  followCount: number;
  byConfidence: Record<Confidence, GroupStats>;
}

export function summarize(preds: readonly Prediction[]): TrackSummary {
  const resolved = preds.filter((p) => p.outcome);
  const n = resolved.length;
  const baseRate = n ? resolved.filter((p) => p.outcome!.profited).length / n : null;
  const brier = n
    ? resolved.reduce((s, p) => s + (p.score.probabilityOfProfit - (p.outcome!.profited ? 1 : 0)) ** 2, 0) / n
    : null;
  const brierBaseline = baseRate === null ? null : baseRate * (1 - baseRate);
  const own = resolved.filter((p) => p.outcome!.source === 'own-sale');
  const follow = resolved.filter(calledProfit);
  const by = (c: Confidence) => groupStats(resolved.filter((p) => p.score.confidence === c));
  return {
    ...groupStats(resolved),
    total: preds.length,
    pending: preds.length - n,
    brier,
    brierBaseline,
    baseRate,
    realizedNet: roundCents(own.reduce((s, p) => s + p.outcome!.realizedNet, 0)),
    ownSales: own.length,
    followNet: roundCents(follow.reduce((s, p) => s + p.outcome!.realizedNet, 0)),
    followCount: follow.length,
    byConfidence: { high: by('high'), medium: by('medium'), low: by('low') },
  };
}

// ---------------------------------------------------------------------------
// Fee provenance (so the UI can warn without importing the fee tables)
// ---------------------------------------------------------------------------

export { feeRatesUnverified } from './economics';

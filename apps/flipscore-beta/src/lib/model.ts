/**
 * The flip-score model: comparables in, FlipScore out. Pure, no I/O, so it can
 * run on the server today and be swapped for a learned model later.
 *
 * Deliberately simple and deliberately humble:
 *  - Evidence is weighted by how close it is to a real sale. Completed sales
 *    count most, platform price suggestions (themselves derived from sales)
 *    next, current asking prices least and discounted.
 *  - Asking-price-only evidence can never score above low confidence.
 *  - Stated intervals are NOT yet calibrated. Once the track record has
 *    50+ resolved outcomes, revisit STATED_SIGMA using the calibration and
 *    coverage figures on the Track record screen.
 */

import type { Comparable, Confidence, EvidenceKind, FlipScore, MarketDepth, Platform, Release } from '../types';
import { DEFAULT_COST_ASSUMPTIONS, costBasisForRetail, type CostAssumptions } from './assumptions';
import { breakEvenPrice } from './economics';

// TODO(calibrate): how far realised prices sit below asking prices. Placeholder
// until enough own-sale outcomes exist to estimate it.
export const ASKING_PRICE_DISCOUNT = 0.85;

/** Relative weight of one observation of each kind. */
export const EVIDENCE_WEIGHT: Record<EvidenceKind, number> = { sold: 1, suggested: 0.7, asking: 0.35 };

/** Minimum stated log-scale sigma per confidence bucket (TODO(calibrate)). */
export const STATED_SIGMA: Record<Confidence, number> = { high: 0.18, medium: 0.3, low: 0.5 };

/** z-score for the 10th/90th percentile: stated ranges are 80% intervals. */
const Z80 = 1.2816;

/** Standard normal CDF (Abramowitz & Stegun 26.2.17). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export interface ScoreInput {
  release: Release;
  retailPrice: number;
  comparables: readonly Comparable[];
  scoredFor: Platform;
  /** Market depth of this exact pressing, if it exists on Discogs yet. */
  market?: MarketDepth | null;
  assumptions?: CostAssumptions;
}

export type ScoreResult = { score: FlipScore; reason: null } | { score: null; reason: string };

const money = (x: number) => `$${x.toFixed(0)}`;
const fmtInt = (n: number) => n.toLocaleString('en-US');

interface CompValue {
  comp: Comparable;
  value: number;
  weight: number;
  salesBased: boolean;
}

function valueComp(c: Comparable): CompValue | null {
  const pts = c.sales.filter((s) => s.price > 0);
  if (!pts.length) return null;
  let wSum = 0;
  let logSum = 0;
  for (const p of pts) {
    const w = EVIDENCE_WEIGHT[p.kind];
    const adjusted = p.kind === 'asking' ? p.price * ASKING_PRICE_DISCOUNT : p.price;
    wSum += w;
    logSum += w * Math.log(adjusted);
  }
  return {
    comp: c,
    value: Math.exp(logSum / wSum),
    weight: c.similarity * Math.sqrt(wSum),
    salesBased: pts.some((p) => p.kind !== 'asking'),
  };
}

export function scoreDrop(input: ScoreInput): ScoreResult {
  const { release, retailPrice, scoredFor } = input;
  const a = input.assumptions ?? DEFAULT_COST_ASSUMPTIONS;
  const valued = input.comparables.map(valueComp).filter((v): v is CompValue => v !== null);
  if (!valued.length) {
    return { score: null, reason: 'No price evidence: no comparable pressings with sales, suggestions or listings.' };
  }

  const wSum = valued.reduce((s, v) => s + v.weight, 0);
  const center = Math.exp(valued.reduce((s, v) => s + v.weight * Math.log(v.value), 0) / wSum);
  const dispersion =
    valued.length > 1
      ? Math.sqrt(valued.reduce((s, v) => s + v.weight * (Math.log(v.value) - Math.log(center)) ** 2, 0) / wSum)
      : 0;
  const avgSim = valued.reduce((s, v) => s + v.comp.similarity, 0) / valued.length;
  const salesBased = valued.filter((v) => v.salesBased);
  const anySold = valued.some((v) => v.comp.sales.some((s) => s.kind === 'sold'));

  let confidence: Confidence = 'medium';
  if (
    salesBased.length >= 4 &&
    avgSim >= 0.65 &&
    release.pressingSize !== null &&
    dispersion < 0.35 &&
    anySold
  ) {
    confidence = 'high';
  } else if (
    salesBased.length <= 1 ||
    avgSim < 0.5 ||
    dispersion > 0.6 ||
    (release.pressingSize === null && salesBased.length < 4)
  ) {
    confidence = 'low';
  }

  const sigma = Math.max(STATED_SIGMA[confidence], dispersion);
  const predictedLow = Math.max(1, Math.floor(center * Math.exp(-Z80 * sigma)));
  const predictedHigh = Math.max(predictedLow + 1, Math.ceil(center * Math.exp(Z80 * sigma)));

  const costBasis = costBasisForRetail(retailPrice, 1, a);
  const breakEven = breakEvenPrice({ cost: costBasis, shipping: a.outboundPostage, supplies: a.supplies, platform: scoredFor });
  const z = (Math.log(Math.max(breakEven, 0.01)) - Math.log(center)) / sigma;
  const probabilityOfProfit = Math.round(Math.min(0.99, Math.max(0.01, 1 - normCdf(z))) * 100) / 100;

  // --- Explanation -----------------------------------------------------------
  const kinds = new Set(valued.flatMap((v) => v.comp.sales.map((s) => s.kind)));
  const parts: string[] = [
    `${valued.length} comp${valued.length === 1 ? '' : 's'} (${salesBased.length} with sales-based prices); weighted value ${money(center)}.`,
  ];
  if (!kinds.has('sold')) {
    parts.push(
      kinds.has('suggested')
        ? 'No completed-sale data: leaning on Discogs price suggestions and asking prices.'
        : `Asking prices only (discounted ${Math.round((1 - ASKING_PRICE_DISCOUNT) * 100)}%). No sales data.`,
    );
  }
  const compPressings = valued.map((v) => v.comp.release.pressingSize).filter((p): p is number => p !== null);
  if (release.pressingSize === null) parts.push('Pressing size unannounced.');
  else if (compPressings.length) {
    const sorted = [...compPressings].sort((x, y) => x - y);
    const typical = sorted[Math.floor(sorted.length / 2)]!;
    if (release.pressingSize < typical * 0.75) parts.push(`Run of ${fmtInt(release.pressingSize)} is smaller than comps' typical ${fmtInt(typical)}.`);
    else if (release.pressingSize > typical * 1.33) parts.push(`Run of ${fmtInt(release.pressingSize)} is larger than comps' typical ${fmtInt(typical)}.`);
  }
  if (dispersion > 0.35) {
    const vals = valued.map((v) => v.value);
    parts.push(`Comps disagree (${money(Math.min(...vals))}–${money(Math.max(...vals))}); range widened.`);
  }
  if (input.market?.numForSale) parts.push(`${fmtInt(input.market.numForSale)} copies of this pressing already listed on Discogs.`);

  const wwhtbt: string[] = [];
  if (confidence === 'low') {
    const allPts = valued.flatMap((v) => v.comp.sales);
    const above = allPts.filter((s) => (s.kind === 'asking' ? s.price * ASKING_PRICE_DISCOUNT : s.price) >= breakEven).length;
    wwhtbt.push(`The market would need to clear ${money(breakEven)} (break-even). ${above} of ${allPts.length} price observations did.`);
    if (!kinds.has('sold') && !kinds.has('suggested')) wwhtbt.push('Asking prices would need to be close to what buyers actually pay.');
    if (release.pressingSize === null) wwhtbt.push('The unannounced run would need to be small. Unannounced runs are often large.');
    if (salesBased.length <= 1) wwhtbt.push('The one or two comps with real price data would need to be representative.');
    if (avgSim < 0.5) wwhtbt.push('Demand would need to carry over from loosely related pressings.');
    wwhtbt.push('No repress or wide restock in the first 60 days.');
  }

  return {
    reason: null,
    score: {
      predictedLow,
      predictedHigh,
      probabilityOfProfit,
      confidence,
      scoredFor,
      comparables: [...input.comparables].sort((x, y) => y.similarity - x.similarity),
      reasoning: parts.join(' '),
      whatWouldHaveToBeTrue: wwhtbt,
      market: input.market ?? null,
    },
  };
}

/**
 * Listing price judgments. Pure and marketplace-agnostic: reads a
 * MarketListing and MarketSignals (never a raw API response), plus your cost
 * basis and your own past sales, and says whether the price is right.
 *
 * Honesty rules baked in here:
 *  - A platform estimate (Discogs' price suggestion) is an estimate, not a
 *    sale price, and every reason that uses one says so.
 *  - The lowest listing is only compared like-for-like when the marketplace
 *    says its condition. Discogs doesn't, so it's reported, never used to
 *    set the range.
 *  - Thin data means "can't judge", with the reason. No guesses.
 *  - The recommendation is always a range with a confidence, plus the one
 *    price an approved reprice would set (inside the range).
 */

import type {
  Confidence, JudgmentReason, ListingJudgment, ListingVerdict, MarketListing, MarketSignals, MediaGrade,
} from '../types';
import { DEFAULT_COST_ASSUMPTIONS, type CostAssumptions } from './assumptions';
import { roundCents, saleBreakdown } from './economics';
import type { FeeSchedule } from './feeSchedules';
import { GRADE_LABEL } from './grades';
import { pct, usd } from './format';

const DAY = 86_400_000;
const Z80 = 1.2816;

/** Default "stale" threshold; configurable (LISTING_STALE_DAYS). */
export const DEFAULT_STALE_DAYS = 60;
/** Fewer owners + wants than this and no sales of your own: too thin to judge. */
export const THIN_COMMUNITY = 10;
/** Below this, an estimate alone is low confidence. */
export const SMALL_COMMUNITY = 25;
/** This many copies for sale or more is heavy competition. */
export const HEAVY_COMPETITION = 15;
/** This few for sale, with more wants than haves, is scarce. */
export const SCARCE_FOR_SALE = 2;
/** A reprice within this fraction of the recommended price counts as following the advice. */
export const FOLLOW_TOLERANCE = 0.03;
/**
 * The live market contradicts the estimate when at least this many copies are for sale and the
 * lowest is under this fraction of the range floor. (Seen on real data: low-value CDs whose
 * estimate is 5-20x what dozens of sellers are asking.)
 */
export const CONTRADICTED_FOR_SALE = 3;
export const CONTRADICTED_RATIO = 0.75;
/** Ranges are whole dollars, or $0.50 steps for cheap items (a used CD at $1.50 isn't "$1-$3"). */
export const FINE_STEP_BELOW = 10;
/** Spread of an estimate-only range at medium confidence. */
const EST_SIGMA = 0.18;

/** A stale listing is nudged down by this much, never below the range. */
export const STALE_CUT = 0.1;

export interface OwnSaleSignal {
  readonly price: number;
  readonly soldAt: string;
  readonly condition: MediaGrade | null;
}

export interface JudgeInput {
  listing: MarketListing;
  /** null = no market data at all for this item. */
  signals: MarketSignals | null;
  costBasis: number | null;
  /** Your own completed sales of the same item, same currency. */
  ownSales: readonly OwnSaleSignal[];
  feeSchedule: FeeSchedule;
  assumptions?: CostAssumptions;
  now: Date;
  staleAfterDays?: number;
  /** When FlipScore last saw the price change, if ever. */
  priceChangedAt: string | null;
}

export type JudgmentBody = Omit<ListingJudgment, 'id' | 'listingKey' | 'outcome'>;

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
/** Nearest 50 cents: prices a person would actually set. */
const tidy = (x: number) => Math.round(x * 2) / 2;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const daysSince = (iso: string, now: Date) => Math.floor((now.getTime() - Date.parse(iso)) / DAY);

/** After fees, postage and supplies, before cost. */
export function proceedsAt(price: number, schedule: FeeSchedule, a: CostAssumptions = DEFAULT_COST_ASSUMPTIONS): number {
  return saleBreakdown({ salePrice: price, shipping: a.outboundPostage, supplies: a.supplies, platform: schedule.platform, feeSchedule: schedule }).net;
}

export function netAt(price: number, costBasis: number | null, schedule: FeeSchedule, a: CostAssumptions = DEFAULT_COST_ASSUMPTIONS): number | null {
  return costBasis === null ? null : roundCents(proceedsAt(price, schedule, a) - costBasis);
}

/** Where a given price would sit against a judgment's range. */
export function verdictAt(price: number, j: Pick<ListingJudgment, 'recommendedLow' | 'recommendedHigh'>): ListingVerdict | null {
  if (j.recommendedLow === null || j.recommendedHigh === null) return null;
  if (price < j.recommendedLow) return 'underpriced';
  if (price > j.recommendedHigh) return 'overpriced';
  return 'in-line';
}

export function judgeListing(input: JudgeInput): JudgmentBody {
  const { listing, signals, costBasis, feeSchedule, now } = input;
  const a = input.assumptions ?? DEFAULT_COST_ASSUMPTIONS;
  const staleAfterDays = input.staleAfterDays ?? DEFAULT_STALE_DAYS;
  const price = listing.price.value;
  const cur = listing.price.currency;
  const grade = listing.condition;
  const reasons: JudgmentReason[] = [];
  const say = (signal: JudgmentReason['signal'], text: string) => reasons.push({ signal, text });

  const daysListed = listing.postedAt ? Math.max(0, daysSince(listing.postedAt, now)) : null;
  const sinceChange = input.priceChangedAt ? daysSince(input.priceChangedAt, now) : null;
  // Only a live listing can go stale: a Draft or Expired one is judged as if relisted today.
  const live = listing.status === 'for-sale';
  const stale = live && daysListed !== null && daysListed > staleAfterDays && (sinceChange === null || sinceChange > staleAfterDays);

  // --- the evidence ------------------------------------------------------------
  const sameCurrency = <T extends { currency: string }>(x: T | null | undefined) => (x && x.currency === cur ? x : null);
  const estimates = signals?.estimates ?? null;
  const est = grade ? sameCurrency(estimates?.find((e) => e.grade === grade)) : null;
  const own = input.ownSales;
  const ownMedian = own.length ? median(own.map((s) => s.price)) : null;
  const have = signals?.have ?? null;
  const want = signals?.want ?? null;
  const community = have !== null && want !== null ? have + want : null;
  const lowest = sameCurrency(signals?.lowestListed);
  const forSale = signals?.numForSale ?? null;

  // Reasons, one per signal, in the order a person would check them.
  if (!grade) say('data', 'The listing has no media condition, so there is no like-for-like estimate.');
  if (est) {
    const diff = (price - est.price) / est.price;
    say('estimate', `Your ${usd(price)} is ${pct(Math.abs(diff))} ${diff >= 0 ? 'above' : 'below'} Discogs' price suggestion for ${GRADE_LABEL[grade!]} (${usd(est.price)}). That's Discogs' estimate from its sales history, not a sale price.`);
  } else if (signals?.estimatesUnavailable) {
    say('estimate', `No price suggestion: ${signals.estimatesUnavailable}`);
  } else if (estimates && estimates.length === 0) {
    say('estimate', 'Discogs has no price suggestion for this release (it gives none when there isn\'t enough sales history).');
  } else if (estimates && grade && !estimates.some((e) => e.grade === grade)) {
    say('estimate', `Discogs gives price suggestions for other grades but not ${GRADE_LABEL[grade]}.`);
  } else if (estimates?.some((e) => e.grade === grade) && !est) {
    say('estimate', `The price suggestion is in a different currency from your listing (${cur}), so it isn't compared.`);
  }
  if (lowest) {
    const like = lowest.condition !== null && lowest.condition === grade;
    say('lowest', like
      ? `Lowest listed in the same condition: ${usd(lowest.price)}.`
      : `Lowest listed: ${usd(lowest.price)}${lowest.condition ? ` in ${GRADE_LABEL[lowest.condition]}` : ''}. ${lowest.condition ? 'A different grade from yours, so it isn\'t a like-for-like comparison.' : 'Discogs doesn\'t say that copy\'s condition, so it may be a worse copy than yours; it isn\'t used to set the range.'}`);
  } else if (signals && forSale === 0) {
    say('lowest', 'Nobody else has it for sale right now.');
  }
  if (forSale !== null && forSale > 0) {
    say('competition', forSale >= HEAVY_COMPETITION
      ? `${forSale} copies for sale: heavy competition.`
      : forSale <= SCARCE_FOR_SALE ? `Only ${forSale} for sale.` : `${forSale} copies for sale.`);
  }
  if (have !== null && want !== null) {
    const ratio = have > 0 ? want / have : null;
    say('have-want', `Have/want ${have}/${want}${ratio !== null ? ` (${ratio.toFixed(1)} wants per owner)` : ''}${community !== null && community < SMALL_COMMUNITY ? ': a small community, so the estimate rests on few sales.' : ratio !== null && ratio >= 1.5 ? ': strong demand.' : '.'}`);
  }
  if (own.length) {
    const grades = [...new Set(own.map((s) => s.condition).filter((g): g is MediaGrade => g !== null))];
    const mixed = grades.length > 1 || (grades.length === 1 && grades[0] !== grade);
    const last = own.reduce((m, s) => (s.soldAt > m ? s.soldAt : m), own[0]!.soldAt);
    const lastLabel = new Date(last).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    say('own-sales', `You've sold this release ${own.length} time${own.length === 1 ? '' : 's'}, median ${usd(ownMedian!)}, last in ${lastLabel}${mixed ? ` (grades: ${grades.map((g) => GRADE_LABEL[g]).join(', ')})` : ''}. These are real sale prices.`);
  }
  if (!live) {
    say('age', `${listing.statusLabel}, not visible to buyers: judged at its current price as if relisted today.`);
  } else if (daysListed !== null) {
    say('age', stale
      ? `Listed ${daysListed} days${sinceChange !== null ? `, price last changed ${sinceChange} days ago` : ' with no price change seen'}: past the ${staleAfterDays}-day stale mark.`
      : `Listed ${daysListed} days.`);
  }

  // --- can it judge? -------------------------------------------------------------
  const base = {
    marketplace: listing.marketplace, listingId: listing.listingId, judgedAt: now.toISOString(), item: listing.item,
    listingStatus: listing.status, price: listing.price, condition: listing.condition, sleeveCondition: listing.sleeveCondition,
    costBasis, daysListed, staleAfterDays, signals,
    ownSales: own.map((s) => ({ price: s.price, soldAt: s.soldAt, condition: s.condition })),
    proceedsAtCurrent: proceedsAt(price, feeSchedule, a),
    netAtCurrent: netAt(price, costBasis, feeSchedule, a),
  };
  const cantJudge = (why: string): JudgmentBody => {
    reasons.unshift({ signal: 'data', text: `Can't judge: ${why}` });
    return {
      ...base, verdict: stale ? 'stale' : 'cant-judge', recommendedLow: null, recommendedHigh: null, confidence: null,
      recommendedPrice: null, netAtRecommended: null, moneyLeftOnTable: 0, reasons,
    };
  };
  if (signals?.blockedFromSale) return cantJudge('Discogs blocks this release from sale.');
  if (!est && ownMedian === null) {
    return cantJudge(signals === null ? 'no market data for this item.' : 'no price suggestion for your grade and no sales of your own to go on. The lowest listing alone is an asking price, often for a worse copy.');
  }
  if (est && ownMedian === null && community !== null && community < THIN_COMMUNITY) {
    return cantJudge(`only ${have} owners and ${want} wants on Discogs, so the suggestion rests on too few sales.`);
  }

  // The lowest listing never sets the range, but it can show the estimate is wrong: several
  // copies asking far less than an estimate-based range would start at. Then the estimate is
  // set aside: without sales of your own there's nothing left to judge from.
  if (est && lowest && forSale !== null && forSale >= CONTRADICTED_FOR_SALE && lowest.price < est.price * Math.exp(-Z80 * EST_SIGMA) * CONTRADICTED_RATIO) {
    const clash = `Discogs' estimate (${usd(est.price)}) conflicts with the live market. ${forSale} copies are for sale from ${usd(lowest.price)}, far below it. Some may be worse copies, but that many that cheap suggests the estimate is too high for this release.`;
    if (ownMedian === null) return cantJudge(`${clash} With no sales of your own to settle it, set the price by hand.`);
    say('lowest', `${clash} It's set aside: the range comes from your own sales alone, at low confidence.`);
    return judged(null, true);
  }
  return judged(est, false);

  function judged(est: { price: number } | null, contradicted: boolean): JudgmentBody {
    // --- the range ----------------------------------------------------------------
    let center: number;
    let sigma: number;
    let confidence: Confidence;
    if (est && ownMedian !== null) {
      const w = own.length >= 2 ? 0.5 : 0.3;
      center = est.price * (1 - w) + ownMedian * w;
      const agree = Math.abs(ownMedian - est.price) / est.price <= 0.15;
      [sigma, confidence] = agree ? [0.12, 'high'] : [0.2, 'medium'];
    } else if (est) {
      center = est.price;
      [sigma, confidence] = community !== null && community < SMALL_COMMUNITY ? [0.3, 'low'] : [EST_SIGMA, 'medium'];
    } else {
      center = ownMedian!;
      [sigma, confidence] = own.length >= 3 ? [0.22, 'medium'] : [0.35, 'low'];
    }
    if (contradicted) confidence = 'low';
    const step = center < FINE_STEP_BELOW ? 0.5 : 1;
    const low = Math.max(step, Math.floor(center * Math.exp(-Z80 * sigma) / step) * step);
    const high = Math.max(low + step, Math.ceil(center * Math.exp(Z80 * sigma) / step) * step);

    // The lowest listing never sets the range, but it can show the estimate is wrong: several
    // copies asking far less than the range's floor. Then an estimate alone isn't trusted.
    if (est && lowest && forSale !== null && forSale >= CONTRADICTED_FOR_SALE && lowest.price < low * CONTRADICTED_RATIO) {
      const clash = `${forSale} copies are for sale from ${usd(lowest.price)}, well under the ${usd(low)}–${usd(high)} range the estimate implies. Some may be worse copies, but that many that cheap suggests the estimate is too high for this release.`;
      if (ownMedian === null) {
        return cantJudge(`Discogs' estimate (${usd(est.price)}) conflicts with the live market. ${clash} With no sales of your own to settle it, set the price by hand.`);
      }
      say('lowest', `${clash} Confidence lowered.`);
      confidence = 'low';
    }

    let target = center;
    const scarce = forSale !== null && forSale <= SCARCE_FOR_SALE && have !== null && want !== null && want > have;
    if (forSale !== null && forSale >= HEAVY_COMPETITION) {
      // Lean low only if the competition is actually cheaper than the middle of the range.
      if (!lowest || lowest.price < center) {
        target = center - 0.35 * (center - low);
        say('competition', 'With that much competition, the recommendation leans to the lower half of the range.');
      } else {
        say('competition', `None of them is listed under ${usd(center)}, so the recommendation doesn't lean lower.`);
      }
    } else if (scarce) target = center + 0.3 * (high - center);
    if (lowest && lowest.price > high) {
      say('lowest', `Every copy for sale is listed above this range (cheapest ${usd(lowest.price)}), so you'd be the cheapest by far.${est ? '' : ' Asking prices aren\'t sales, but your own sales may be out of date.'}`);
    }
    target = clamp(tidy(target), low, high);

    let verdict: ListingVerdict = price < low ? 'underpriced' : price > high ? 'overpriced' : 'in-line';
    let recommendedPrice: number | null = target;
    if (stale) {
      verdict = 'stale';
      if (price > low) {
        recommendedPrice = clamp(tidy(Math.min(target, price * (1 - STALE_CUT))), low, high);
      } else {
        recommendedPrice = null;
        say('age', 'It\'s already at the bottom of the range and still unsold, so a cut isn\'t recommended: the estimate may be too high for this copy. Check the condition and description.');
      }
    }
    const proceedsRec = recommendedPrice === null ? null : proceedsAt(recommendedPrice, feeSchedule, a);
    const moneyLeftOnTable = verdict === 'underpriced' && proceedsRec !== null ? Math.max(0, roundCents(proceedsRec - base.proceedsAtCurrent)) : 0;

    return {
      ...base, verdict, recommendedLow: low, recommendedHigh: high, confidence, recommendedPrice,
      netAtRecommended: recommendedPrice === null ? null : netAt(recommendedPrice, costBasis, feeSchedule, a),
      moneyLeftOnTable, reasons,
    };
  }
}

/** The one-line action the Listings table shows. */
export function suggestedAction(j: Pick<ListingJudgment, 'verdict' | 'recommendedPrice' | 'price'> | null): string {
  if (!j) return '—';
  const p = j.recommendedPrice;
  switch (j.verdict) {
    case 'underpriced': return p !== null ? `Raise to ${usd(p)}` : 'Review';
    case 'overpriced': return p !== null ? `Lower to ${usd(p)}` : 'Review';
    case 'stale': return p !== null && p < j.price.value ? `Cut to ${usd(p)}` : 'Review listing';
    case 'in-line': return 'Keep';
    default: return 'Needs data';
  }
}

/** True when a new price is within FOLLOW_TOLERANCE of what the judgment recommended. */
export function followedAdvice(newPrice: number, j: Pick<ListingJudgment, 'recommendedPrice'>): boolean | null {
  if (j.recommendedPrice === null) return null;
  return Math.abs(newPrice - j.recommendedPrice) <= j.recommendedPrice * FOLLOW_TOLERANCE;
}

export function withinRange(price: number, j: Pick<ListingJudgment, 'recommendedLow' | 'recommendedHigh'>): boolean | null {
  if (j.recommendedLow === null || j.recommendedHigh === null) return null;
  return price >= j.recommendedLow && price <= j.recommendedHigh;
}

export const VERDICT_LABEL: Record<ListingVerdict, string> = {
  underpriced: 'UNDERPRICED', 'in-line': 'IN LINE', overpriced: 'OVERPRICED', stale: 'STALE', 'cant-judge': "CAN'T JUDGE",
};

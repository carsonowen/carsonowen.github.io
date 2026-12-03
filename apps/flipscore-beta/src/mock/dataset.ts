/**
 * ============================================================================
 *  ALL DATA PRODUCED BY THIS MODULE IS FABRICATED.
 *  Artists, releases, stores, prices, sales and outcomes are invented. Nothing
 *  here reflects a real market. Generation is seeded (MOCK_SEED) and pinned to
 *  a fixed clock (MOCK_NOW) so every load produces identical data.
 * ============================================================================
 *
 * How the fake world works — so the demo is honest rather than flattering:
 *
 *  1. Each release has a hidden TRUE market median, driven by artist demand,
 *     pressing size, variant appeal and noise.
 *  2. The "model" never sees the truth. It sees comparables: past variants
 *     whose prices drift from the truth more the less similar they are. Its
 *     prediction is a similarity-weighted geometric mean of comp medians, and
 *     its confidence comes from how many comps it has and how similar they are.
 *  3. Stated intervals are fixed-width per confidence bucket. They are NOT
 *     tuned to be right: high-confidence ranges come out a bit too narrow and
 *     low-confidence ranges a bit too wide, which the track record exposes.
 *  4. After a drop, things the model could not know happen: represses crater
 *     prices, sync placements spike them. Those produce confident wrong calls.
 */

import { breakEvenPrice, netProceeds, roundCents } from '../lib/economics';
import { DEFAULT_COST_ASSUMPTIONS, costBasisForRetail } from '../lib/assumptions';
import type {
  Comparable,
  ComparableSale,
  Confidence,
  Drop,
  DropStatus,
  FlipScore,
  InventoryLot,
  LotSale,
  PurchaseLimit,
  Platform,
  Prediction,
  PredictionOutcome,
  Release,
  ScoredDrop,
  Valuation,
} from '../types';
import { ARTISTS, LABELS, PRESSING_SIZES, RETAIL_PRICES, STORES, VARIANTS, type MockArtist } from './catalog';
import { createRng, type Rng } from './rng';

export const MOCK_SEED = 20261201;
export const MOCK_NOW = '2026-12-01T18:00:00.000Z';

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** z-score for the 10th/90th percentile: stated ranges are 80% intervals. */
const Z80 = 1.2816;
/** Stated log-scale sigma per confidence bucket (deliberately not tuned). */
const STATED_SIGMA: Record<Confidence, number> = { high: 0.16, medium: 0.27, low: 0.5 };
const VALUATION_SIGMA: Record<Confidence, number> = { high: 0.12, medium: 0.22, low: 0.4 };
const SCORED_FOR: Platform = 'discogs';

export interface MockDataset {
  readonly asOf: string;
  readonly drops: readonly ScoredDrop[];
  readonly inventory: readonly InventoryLot[];
  readonly valuations: Readonly<Record<string, Valuation>>;
  readonly predictions: readonly Prediction[];
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const iso = (ms: number) => new Date(ms).toISOString();
const isoDate = (ms: number) => iso(ms).slice(0, 10);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const money = (x: number) => `$${x.toFixed(0)}`;
const fmtInt = (n: number) => n.toLocaleString('en-US');

/** Standard normal CDF (Abramowitz & Stegun 26.2.17). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function scarcity(pressing: number): number {
  if (pressing <= 300) return 0.45;
  if (pressing <= 500) return 0.3;
  if (pressing <= 750) return 0.2;
  if (pressing <= 1000) return 0.1;
  if (pressing <= 1500) return 0;
  if (pressing <= 2000) return -0.1;
  if (pressing <= 3000) return -0.2;
  return -0.3;
}

// ---------------------------------------------------------------------------
// One release: truth, comps, score
// ---------------------------------------------------------------------------

interface Truth {
  /** Market median absent surprises. */
  median: number;
  /** Market median after post-drop surprises. */
  postMedian: number;
  surprise: string | null;
}

interface Candidate {
  release: Release;
  artist: MockArtist;
  retail: number;
  costBasis: number;
  storeName: string;
  storeSlug: string;
  dropTime: number;
  truth: Truth;
  score: FlipScore;
  breakEven: number;
}

function makeComparables(rng: Rng, artist: MockArtist, truth: Truth, dropTime: number): Comparable[] {
  const n = Math.max(1, Math.min(6, Math.round(1 + artist.popularity * 4 + rng.normal(0, 1.2))));
  const comps: Comparable[] = [];
  for (let i = 0; i < n; i++) {
    const similarity = roundCents(rng.range(0.35, 0.97));
    const drift = 0.12 + 0.6 * (1 - similarity);
    const compMedian = truth.median * Math.exp(rng.normal(0, drift));
    const otherArtist = similarity < 0.5 && rng.chance(0.5);
    const compArtist = otherArtist
      ? rng.pick(ARTISTS.filter((a) => a.genre === artist.genre && a.name !== artist.name))
      : artist;
    const yearsBack = rng.range(1, 6);
    const compRelease: Release = {
      artist: compArtist.name,
      title: rng.pick(compArtist.albums),
      label: rng.pick(LABELS[compArtist.genre]),
      variant: rng.pick(VARIANTS).name,
      pressingSize: rng.chance(0.8) ? rng.pick(PRESSING_SIZES) : null,
      releaseDate: isoDate(dropTime - yearsBack * 365 * DAY),
      discogsReleaseId: rng.int(10_000_000, 33_000_000),
      discogsMasterId: null,
    };
    const k = rng.int(2, 8);
    const sales: ComparableSale[] = Array.from({ length: k }, () => ({
      date: isoDate(dropTime - rng.range(20, 900) * DAY),
      price: roundCents(compMedian * Math.exp(rng.normal(0, 0.16))),
      platform: (rng.chance(0.7) ? 'discogs' : 'ebay') as Platform,
      kind: 'sold' as const,
    })).sort((a, b) => b.date.localeCompare(a.date));
    comps.push({ release: compRelease, retailPrice: rng.pick(RETAIL_PRICES[compArtist.genre]), similarity, sales });
  }
  return comps.sort((a, b) => b.similarity - a.similarity);
}

function scoreFromComps(
  release: Release,
  comps: Comparable[],
  costBasis: number,
): { score: FlipScore; breakEven: number } {
  let wSum = 0;
  let logSum = 0;
  for (const c of comps) {
    const w = c.similarity * Math.sqrt(c.sales.length);
    wSum += w;
    logSum += w * Math.log(median(c.sales.map((s) => s.price)));
  }
  const center = Math.exp(logSum / wSum);
  const avgSim = comps.reduce((s, c) => s + c.similarity, 0) / comps.length;
  const nSales = comps.reduce((s, c) => s + c.sales.length, 0);

  let confidence: Confidence = 'medium';
  if (comps.length >= 4 && avgSim >= 0.62 && release.pressingSize !== null) confidence = 'high';
  else if (comps.length <= 2 || avgSim < 0.55 || (release.pressingSize === null && comps.length < 4)) confidence = 'low';

  const sigma = STATED_SIGMA[confidence];
  const predictedLow = Math.floor(center * Math.exp(-Z80 * sigma));
  const predictedHigh = Math.max(predictedLow + 1, Math.ceil(center * Math.exp(Z80 * sigma)));

  const a = DEFAULT_COST_ASSUMPTIONS;
  const breakEven = breakEvenPrice({ cost: costBasis, shipping: a.outboundPostage, supplies: a.supplies, platform: SCORED_FOR });
  const z = (Math.log(breakEven) - Math.log(center)) / sigma;
  const probabilityOfProfit = Math.round(Math.min(0.99, Math.max(0.01, 1 - normCdf(z))) * 100) / 100;

  const allSales = comps.flatMap((c) => c.sales);
  const above = allSales.filter((s) => s.price >= breakEven).length;
  const medians = comps.map((c) => median(c.sales.map((s) => s.price)));
  const years = allSales.map((s) => s.date.slice(0, 4)).sort();
  const yearSpan = years[0] === years[years.length - 1] ? years[0] : `${years[0]}–${years[years.length - 1]}`;
  const top = comps[0]!;

  const parts: string[] = [
    `${comps.length} comp${comps.length === 1 ? '' : 's'}, ${nSales} sales (${yearSpan}); weighted median ${money(center)}.`,
  ];
  const compPressings = comps.map((c) => c.release.pressingSize).filter((p): p is number => p !== null);
  if (release.pressingSize === null) parts.push('Pressing size unannounced.');
  else if (compPressings.length) {
    const typical = median(compPressings);
    if (release.pressingSize < typical * 0.75) parts.push(`Run of ${fmtInt(release.pressingSize)} is smaller than comps' typical ${fmtInt(typical)}.`);
    else if (release.pressingSize > typical * 1.33) parts.push(`Run of ${fmtInt(release.pressingSize)} is larger than comps' typical ${fmtInt(typical)}.`);
    else parts.push(`Run of ${fmtInt(release.pressingSize)} is in line with comps.`);
  }
  if (medians.length > 1) {
    const lo = Math.min(...medians);
    const hi = Math.max(...medians);
    if (hi / lo > 1.6) parts.push(`Comp medians disagree (${money(lo)}–${money(hi)}).`);
  }
  if (avgSim < 0.55) parts.push('Closest comps are a loose match.');

  const wwhtbt: string[] = [];
  if (confidence === 'low') {
    wwhtbt.push(`The market would need to clear ${money(breakEven)} (break-even). ${above} of ${allSales.length} comparable sales did.`);
    if (release.pressingSize === null) {
      const ref = top.release.pressingSize;
      wwhtbt.push(
        ref
          ? `The unannounced run would need to be near the closest comp's ${fmtInt(ref)}. Unannounced runs are often large.`
          : 'The unannounced run would need to be small. Unannounced runs are often large.',
      );
    }
    if (comps.length <= 2) {
      wwhtbt.push(
        `${top.release.artist} — ${top.release.title} (${top.release.variant}) would need to be representative. It carries most of the weight at similarity ${top.similarity.toFixed(2)}.`,
      );
    }
    if (avgSim < 0.55) wwhtbt.push('Demand would need to carry over from loosely related releases (different era, variant or artist).');
    wwhtbt.push('No repress or wide restock in the first 60 days.');
  }

  return {
    breakEven,
    score: {
      predictedLow,
      predictedHigh,
      probabilityOfProfit,
      confidence,
      scoredFor: SCORED_FOR,
      comparables: comps,
      reasoning: parts.join(' '),
      whatWouldHaveToBeTrue: wwhtbt,
    },
  };
}

function makeCandidate(rng: Rng, used: Set<string>, dropTime: number, nowMs: number): Candidate {
  let artist: MockArtist;
  let title: string;
  let variant: (typeof VARIANTS)[number];
  let key: string;
  do {
    artist = rng.pick(ARTISTS);
    title = rng.pick(artist.albums);
    variant = rng.pick(VARIANTS);
    key = `${artist.name}|${title}|${variant.name}`;
  } while (used.has(key));
  used.add(key);

  const announced = rng.chance(0.68);
  const truePressing = announced ? rng.pick(PRESSING_SIZES) : rng.pick([1000, 1500, 2000, 3000, 5000]);
  const releaseMs = dropTime + rng.range(0, 90) * DAY;
  const release: Release = {
    artist: artist.name,
    title,
    label: rng.pick(LABELS[artist.genre]),
    variant: variant.name,
    pressingSize: announced ? truePressing : null,
    releaseDate: isoDate(releaseMs),
    discogsReleaseId: releaseMs < nowMs ? rng.int(10_000_000, 33_000_000) : null,
    discogsMasterId: null,
  };
  const retail = rng.pick(RETAIL_PRICES[artist.genre]);
  const costBasis = costBasisForRetail(retail);

  const hype = artist.popularity * 0.9 + scarcity(truePressing) + variant.appeal + rng.normal(0, 0.25);
  const logMult = 0.37 + 0.9 * (hype - 0.65) + rng.normal(0, 0.2);
  const trueMedian = retail * Math.exp(logMult);
  let surprise: string | null = null;
  let mult = 1;
  const roll = rng.next();
  if (roll < 0.12) {
    surprise = `Repress announced ${rng.int(9, 40)} days after the drop.`;
    mult = rng.range(0.5, 0.7);
  } else if (roll < 0.17) {
    surprise = `Sync placement (TV/streaming) ${rng.int(5, 25)} days after the drop.`;
    mult = rng.range(1.4, 1.9);
  } else if (roll < 0.21) {
    surprise = 'Store restocked a second batch two weeks later.';
    mult = rng.range(0.7, 0.85);
  }
  const truth: Truth = { median: trueMedian, postMedian: trueMedian * mult, surprise };

  const comps = makeComparables(rng, artist, truth, dropTime);
  const { score, breakEven } = scoreFromComps(release, comps, costBasis);
  const store = rng.pick(STORES);
  return {
    release,
    artist,
    retail,
    costBasis,
    storeName: store.slug === 'label-store' ? `${release.label} store` : store.name,
    storeSlug: store.slug,
    dropTime,
    truth,
    score,
    breakEven,
  };
}

// ---------------------------------------------------------------------------
// Purchase limits: most hyped drops carry one; some pages don't say.
// ---------------------------------------------------------------------------

function mockLimit(rng: Rng): PurchaseLimit | null {
  if (rng.chance(0.3)) return null;
  const max = rng.pick([1, 1, 2, 2, 2, 3, 4, 4, 5]);
  const scope = rng.pick(['customer', 'customer', 'household', 'order'] as const);
  return { max, scope, source: 'parsed', evidence: `Limit ${max} per ${scope}.` };
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

function outcomeFor(
  c: Candidate,
  salePrice: number,
  platform: Platform,
  source: PredictionOutcome['source'],
  recordedAt: number,
  cost: number = c.costBasis,
): PredictionOutcome {
  const a = DEFAULT_COST_ASSUMPTIONS;
  const net = netProceeds({ salePrice, shipping: a.outboundPostage, supplies: a.supplies, platform });
  const realizedNet = roundCents(net - cost);
  return {
    recordedAt: iso(recordedAt),
    source,
    salePrice,
    platform,
    netProceeds: net,
    realizedNet,
    profited: realizedNet > 0,
    note: c.truth.surprise,
  };
}

// ---------------------------------------------------------------------------
// Dataset
// ---------------------------------------------------------------------------

export function generateDataset(seed: number = MOCK_SEED): MockDataset {
  const rng = createRng(seed);
  const nowMs = Date.parse(MOCK_NOW);
  const used = new Set<string>();

  // --- Drops (40) ----------------------------------------------------------
  const dropPlan: { status: DropStatus; count: number; when: () => number }[] = [
    { status: 'upcoming', count: 14, when: () => nowMs + rng.range(2 * HOUR, 14 * DAY) },
    { status: 'live', count: 10, when: () => nowMs - rng.range(0.2 * HOUR, 36 * HOUR) },
    { status: 'sold-out', count: 16, when: () => nowMs - rng.range(1 * DAY, 75 * DAY) },
  ];
  const dropCandidates: { c: Candidate; status: DropStatus; id: string }[] = [];
  let dropSeq = 0;
  for (const plan of dropPlan) {
    for (let i = 0; i < plan.count; i++) {
      const c = makeCandidate(rng, used, plan.when(), nowMs);
      dropCandidates.push({ c, status: plan.status, id: `drp-${String(++dropSeq).padStart(3, '0')}` });
    }
  }

  // --- Historical drops: in the track record only (70) -----------------------
  const historical: Candidate[] = Array.from({ length: 70 }, () =>
    makeCandidate(rng, used, nowMs - rng.range(35, 540) * DAY, nowMs),
  );

  // --- Inventory (25): pick by outcome quota so the mix is realistic -------
  const soldOut = dropCandidates.filter((d) => d.status === 'sold-out').map((d) => d.c);
  const pool = rng.shuffle([...historical, ...soldOut]);
  const age = (c: Candidate) => (nowMs - c.dropTime) / DAY;
  const a = DEFAULT_COST_ASSUMPTIONS;
  const taken = new Set<Candidate>();

  interface Plan {
    c: Candidate;
    sold: boolean;
    platform: Platform;
    soldPrice?: number;
    soldAt?: number;
  }
  const holdings: Plan[] = [];

  const ownSaleNet = (c: Candidate, price: number, platform: Platform) =>
    netProceeds({ salePrice: price, shipping: a.outboundPostage, supplies: a.supplies, platform }) - c.costBasis;

  const takeSold = (count: number, accept: (net: number) => boolean) => {
    for (const c of pool) {
      if (holdings.filter((h) => h.sold && accept(ownSaleNet(h.c, h.soldPrice!, h.platform))).length >= count) return;
      if (taken.has(c) || age(c) < 40) continue;
      // Flippers mostly buy what the model likes, but not always.
      if (c.score.probabilityOfProfit < 0.45 && !rng.chance(0.25)) continue;
      const platform: Platform = rng.chance(0.65) ? 'discogs' : 'ebay';
      const price = roundCents(c.truth.postMedian * Math.exp(rng.normal(0, 0.15)));
      if (!accept(ownSaleNet(c, price, platform))) continue;
      const soldAt = c.dropTime + rng.range(7, Math.min(150, age(c) - 1)) * DAY;
      taken.add(c);
      holdings.push({ c, sold: true, platform, soldPrice: price, soldAt });
    }
  };
  takeSold(4, (n) => n > 8); // winners
  takeSold(3, (n) => n >= -5 && n <= 8); // break-evens
  takeSold(3, (n) => n < -5); // bricks

  const takeUnsold = (count: number, accept: (c: Candidate) => boolean) => {
    let got = 0;
    for (const c of pool) {
      if (got >= count) return;
      if (taken.has(c) || age(c) > 240 || age(c) < 3 || !accept(c)) continue;
      taken.add(c);
      holdings.push({ c, sold: false, platform: rng.chance(0.65) ? 'discogs' : 'ebay' });
      got++;
    }
  };
  takeUnsold(6, (c) => c.truth.postMedian > c.breakEven * 1.15 && age(c) < 60);
  takeUnsold(4, (c) => Math.abs(c.truth.postMedian / c.breakEven - 1) <= 0.15);
  takeUnsold(5, (c) => c.truth.postMedian < c.breakEven * 0.85 && age(c) > 60); // bricks sit

  // Lots: bulk buys are common (2x, 4x, 10x), and big lots sell off over time.
  const QUANTITIES = [1, 1, 1, 1, 2, 2, 3, 4, 5, 10];
  const dropIdOf = new Map(dropCandidates.map((d) => [d.c, d.id] as const));
  const inventory: InventoryLot[] = [];
  const valuations: Record<string, Valuation> = {};
  const ownSales = new Map<Candidate, { price: number; platform: Platform; at: number; unitCost: number; lotSize: number }>();
  holdings
    .sort((x, y) => y.c.dropTime - x.c.dropTime)
    .forEach((h, i) => {
      const id = `lot-${String(i + 1).padStart(3, '0')}`;
      const quantity = rng.pick(QUANTITIES);
      const unitCost = costBasisForRetail(h.c.retail, quantity);
      const center = h.c.truth.postMedian * Math.exp(rng.normal(0, 0.05));
      const nComps = h.c.score.comparables.length;
      const confidence: Confidence = nComps >= 4 ? 'high' : nComps <= 2 ? 'low' : 'medium';
      const sales: LotSale[] = [];
      const addSale = (qty: number, price: number, at: number) =>
        sales.push({
          id: `${id}-s${sales.length + 1}`, quantity: qty, unitPrice: roundCents(price), shippingChargedPerUnit: 0,
          platform: h.platform, date: iso(Math.min(at, nowMs - HOUR)),
        });
      if (h.sold) {
        // Sell the whole lot off in a few batches, starting with the planned sale.
        let left = quantity;
        let at = h.soldAt!;
        while (left > 0) {
          const q = Math.min(left, rng.int(1, Math.max(1, Math.ceil(left / 2))));
          addSale(q, sales.length ? h.soldPrice! * Math.exp(rng.normal(0, 0.1)) : h.soldPrice!, at);
          left -= q;
          at += rng.range(3, 30) * DAY;
        }
      } else if (quantity > 1 && age(h.c) > 30 && rng.chance(0.6)) {
        addSale(rng.int(1, quantity - 1), h.c.truth.postMedian * Math.exp(rng.normal(0, 0.12)), h.c.dropTime + rng.range(7, Math.min(60, age(h.c) - 1)) * DAY);
      }
      const remaining = quantity - sales.reduce((n, x) => n + x.quantity, 0);
      const listed = remaining > 0 && rng.chance(0.65);
      inventory.push({
        id,
        release: h.c.release,
        quantity,
        unitCost,
        purchaseDate: iso(h.c.dropTime + rng.range(0, 2) * HOUR),
        platform: h.platform,
        listedPrice: listed ? Math.round(center * rng.range(1.05, 1.35)) - 0.01 : null,
        sales,
        dropId: dropIdOf.get(h.c) ?? null,
      });
      const first = sales[0];
      if (first) ownSales.set(h.c, { price: first.unitPrice, platform: first.platform, at: Date.parse(first.date), unitCost, lotSize: quantity });
      if (remaining > 0) {
        const s = VALUATION_SIGMA[confidence];
        valuations[id] = {
          low: Math.floor(center * Math.exp(-Z80 * s)),
          high: Math.ceil(center * Math.exp(Z80 * s)),
          confidence,
          asOf: MOCK_NOW,
          basis: 'recent sales of this pressing (mock)',
        };
      }
    });

  // --- Predictions: every scored drop is logged ------------------------------
  const predictions: Prediction[] = [];
  let predSeq = 0;
  const logPrediction = (c: Candidate, predictedAt: number, dropId: string | null) => {
    let outcome: PredictionOutcome | null = null;
    const own = ownSales.get(c);
    if (own) {
      const o = outcomeFor(c, own.price, own.platform, 'own-sale', own.at, own.unitCost);
      outcome = own.lotSize > 1 ? { ...o, note: [o.note, `First sale from a lot of ${own.lotSize}.`].filter(Boolean).join(' ') } : o;
    }
    else if (nowMs - c.dropTime >= 30 * DAY) {
      const price = roundCents(c.truth.postMedian * Math.exp(rng.normal(0, 0.1)));
      outcome = outcomeFor(c, price, SCORED_FOR, 'market-30d-median', c.dropTime + 30 * DAY);
    }
    predictions.push({
      id: `pred-${String(++predSeq).padStart(3, '0')}`,
      dropId,
      predictedAt: iso(Math.min(predictedAt, nowMs - HOUR)),
      release: c.release,
      costBasis: c.costBasis,
      platform: SCORED_FOR,
      score: c.score,
      outcome,
    });
  };
  for (const d of dropCandidates) logPrediction(d.c, Math.min(d.c.dropTime - rng.range(1, 6) * DAY, nowMs - rng.range(1, 96) * HOUR), d.id);
  for (const c of historical) logPrediction(c, c.dropTime - rng.range(1, 7) * DAY, null);
  predictions.sort((x, y) => y.predictedAt.localeCompare(x.predictedAt));

  const drops: ScoredDrop[] = dropCandidates.map(({ c, status, id }) => {
    const drop: Drop = {
      id,
      release: c.release,
      retailPrice: c.retail,
      storeName: c.storeName,
      storeUrl: `https://example.com/${c.storeSlug}/${id}`,
      dropTime: iso(c.dropTime),
      status,
      purchaseLimit: mockLimit(rng),
    };
    return { drop, score: c.score };
  });

  return { asOf: MOCK_NOW, drops, inventory, valuations, predictions };
}

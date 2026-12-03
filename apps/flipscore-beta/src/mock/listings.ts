/**
 * Demo data for the Listings and Review screens. ALL FABRICATED.
 *
 * Listings are made up for the fabricated inventory lots (plus a few with no
 * lot, for the "Needs cost" queue), with made-up market signals. They are
 * judged by the real judgment code (src/lib/judge.ts), so the verdicts,
 * ranges and reasoning are what the live app would say about this data.
 */

import { DISCOGS_FEES } from '../lib/feeSchedules';
import { MEDIA_GRADES } from '../lib/grades';
import { judgeListing, netAt, verdictAt, followedAdvice, withinRange } from '../lib/judge';
import { remainingQuantity } from '../lib/lots';
import type {
  ImportReport, InventoryLot, ListingJudgment, ListingProposal, ListingRow, MarketListing, MarketSignals, MediaGrade, OwnSale, Valuation,
} from '../types';
import { ARTISTS } from './catalog';
import { createRng } from './rng';

const DAY = 86_400_000;
const GRADE_RATIO: Record<MediaGrade, number> = { M: 1.15, NM: 1, 'VG+': 0.78, VG: 0.55, 'G+': 0.38, G: 0.28, F: 0.18, P: 0.12 };

export interface ListingDemo {
  rows: ListingRow[];
  judgments: ListingJudgment[];
  proposals: ListingProposal[];
  signals: Record<string, MarketSignals>;
  ownSales: OwnSale[];
  lastImport: ImportReport;
}

export function generateListingDemo(lots: readonly InventoryLot[], valuations: Readonly<Record<string, Valuation>>, asOfIso: string, seed = 11): ListingDemo {
  const rng = createRng(seed);
  const asOf = Date.parse(asOfIso);
  const iso = (ms: number) => new Date(ms).toISOString();
  const tidy = (x: number) => Math.max(5, Math.round(x)) - 0.01;
  let seq = 0;
  const signals: Record<string, MarketSignals> = {};

  const makeSignals = (itemId: string, center: number, k: number): MarketSignals => {
    const s: MarketSignals = {
      marketplace: 'discogs', itemId, fetchedAt: iso(asOf - rng.range(1, 20) * 3_600_000),
      estimates: MEDIA_GRADES.map((g) => ({ grade: g, price: Math.round(center * GRADE_RATIO[g] * 100) / 100, currency: 'USD' })),
      estimatesUnavailable: null,
      lowestListed: { price: Math.round(center * rng.range(0.55, 0.95) * 100) / 100, currency: 'USD', condition: null },
      numForSale: rng.int(1, 34), blockedFromSale: false, have: rng.int(40, 2800), want: rng.int(60, 2400),
    };
    // A few of the awkward cases the live app meets.
    if (k % 7 === 3) return { ...s, estimates: [] };
    if (k % 11 === 6) return { ...s, have: 3, want: 4, numForSale: 1 };
    if (k % 9 === 8) return { ...s, lowestListed: null, numForSale: 0 };
    return s;
  };

  const listingFor = (o: { itemId: string; artist: string; title: string; format: string; price: number; grade: MediaGrade; postedDaysAgo: number; status?: MarketListing['status']; ext?: string | null }): MarketListing => {
    const id = String(610_000 + ++seq);
    const status = o.status ?? 'for-sale';
    return {
      marketplace: 'discogs', listingId: id, status, statusLabel: status === 'sold' ? 'Sold' : status === 'draft' ? 'Draft' : 'For Sale',
      price: { value: o.price, currency: 'USD' }, condition: o.grade, sleeveCondition: o.grade, postedAt: iso(asOf - o.postedDaysAgo * DAY),
      comments: o.grade === 'M' ? 'Sealed.' : '', allowOffers: rng.chance(0.3),
      item: { marketplace: 'discogs', itemId: o.itemId, artist: o.artist, title: o.title, format: o.format, year: 2026, catalogNumber: null, thumb: null, url: null },
      url: null, owner: { location: null, externalId: o.ext ?? null, weight: 230, formatQuantity: 1, quantity: null },
    };
  };

  const rows: ListingRow[] = [];
  const judgments: ListingJudgment[] = [];
  const judge = (l: MarketListing, cost: number | null, at: number) => {
    const body = judgeListing({
      listing: l, signals: signals[l.item.itemId] ?? null, costBasis: cost, ownSales: [], feeSchedule: DISCOGS_FEES,
      now: new Date(at), priceChangedAt: null,
    });
    const j: ListingJudgment = { id: `jdg-demo-${judgments.length + 1}`, listingKey: `discogs:${l.listingId}`, ...body, outcome: null };
    judgments.push(j);
    return j;
  };
  const addRow = (l: MarketListing, lotId: string | null, cost: number | null, matchReason: string | null) => {
    const j = l.status === 'for-sale' ? judge(l, cost, asOf - rng.range(0.5, 6) * 3_600_000) : null;
    rows.push({
      key: `discogs:${l.listingId}`, listing: l, lotId, matchReason, costBasis: cost, firstSeenAt: l.postedAt ?? asOfIso,
      priceChangedAt: null, judgment: j, judgmentNote: null, pendingProposalId: null,
    });
  };

  // Listings for the lots that are held, on Discogs, and linked to a release.
  let k = 0;
  for (const lot of lots) {
    const left = remainingQuantity(lot);
    if (left <= 0 || lot.platform !== 'discogs' || !lot.release.discogsReleaseId) continue;
    k++;
    if (k % 4 === 0) continue; // some lots aren't listed yet: "Create listing" in Inventory
    const v = valuations[lot.id];
    const center = v ? (v.low + v.high) / 2 / 1.15 : lot.unitCost * 1.3; // valuation is for sealed copies
    const itemId = String(lot.release.discogsReleaseId);
    signals[itemId] = makeSignals(itemId, center, k);
    const copies = Math.min(left, rng.chance(0.3) ? 2 : 1);
    for (let c = 0; c < copies; c++) {
      const grade: MediaGrade = rng.chance(0.75) ? 'M' : 'NM';
      const l = listingFor({
        itemId, artist: lot.release.artist, title: lot.release.title, format: `LP, ${lot.release.variant}`,
        price: tidy(center * GRADE_RATIO[grade] * rng.range(0.55, 1.5)), grade, postedDaysAgo: rng.range(1, 140),
      });
      addRow(l, lot.id, lot.unitCost, 'release id');
    }
  }

  // Listings with no lot: the "Needs cost" queue.
  const strays = [ARTISTS[13]!, ARTISTS[18]!, ARTISTS[6]!, ARTISTS[13]!];
  strays.forEach((a, i) => {
    const itemId = String(940_001 + (i === 3 ? 0 : i));
    const center = rng.range(18, 45);
    signals[itemId] ??= makeSignals(itemId, center, 20 + i);
    const grade: MediaGrade = rng.pick(['NM', 'VG+', 'VG+', 'VG'] as const);
    addRow(listingFor({ itemId, artist: a.name, title: a.albums[a.albums.length - 1]!, format: 'LP, Album, Used', price: tidy(center * GRADE_RATIO[grade] * rng.range(0.8, 1.2)), grade, postedDaysAgo: rng.range(5, 90) }), null, null, null);
  });

  // Past listings that sold or were repriced: the track record of the advice.
  for (let i = 0; i < 16; i++) {
    const a = ARTISTS[(i * 5) % ARTISTS.length]!;
    const itemId = String(950_001 + i);
    const center = rng.range(22, 70);
    signals[itemId] = makeSignals(itemId, center, 40 + i * 2);
    const grade: MediaGrade = rng.chance(0.6) ? 'M' : 'NM';
    const judgedAt = asOf - rng.range(20, 120) * DAY;
    const l0 = listingFor({ itemId, artist: a.name, title: a.albums[i % a.albums.length]!, format: 'LP', price: tidy(center * GRADE_RATIO[grade] * rng.range(0.6, 1.5)), grade, postedDaysAgo: (asOf - judgedAt) / DAY + rng.range(3, 40) });
    const j = judge(l0, null, judgedAt);
    if (j.recommendedLow === null) {
      judgments.pop();
      continue;
    }
    const followed = rng.chance(0.6);
    const days = rng.int(3, 45);
    const at = judgedAt + days * DAY;
    let soldPrice = l0.price.value;
    if (followed && j.recommendedPrice !== null && j.verdict !== 'in-line') {
      soldPrice = j.recommendedPrice;
      judgments[judgments.length - 1] = {
        ...j,
        outcome: { recordedAt: iso(at), kind: 'repriced', price: soldPrice, via: 'import', withinRange: withinRange(soldPrice, j), followedAdvice: followedAdvice(soldPrice, j), daysAfterJudgment: days },
      };
    } else {
      judgments[judgments.length - 1] = {
        ...j,
        outcome: { recordedAt: iso(at), kind: 'sold', price: soldPrice, via: 'import', withinRange: withinRange(soldPrice, j), followedAdvice: null, daysAfterJudgment: days },
      };
    }
    rows.push({
      key: `discogs:${l0.listingId}`, listing: { ...l0, status: 'sold', statusLabel: 'Sold', price: { value: soldPrice, currency: 'USD' } },
      lotId: null, matchReason: null, costBasis: null, firstSeenAt: l0.postedAt!, priceChangedAt: null,
      judgment: judgments[judgments.length - 1]!, judgmentNote: null, pendingProposalId: null,
    });
  }

  // Two suggestions waiting in the review queue.
  const proposals: ListingProposal[] = [];
  for (const verdict of ['underpriced', 'stale'] as const) {
    const r = rows.find((x) => x.judgment?.verdict === verdict && x.judgment.recommendedPrice !== null && x.listing.status === 'for-sale' && !x.pendingProposalId);
    if (!r || !r.judgment || !r.listing.condition) continue;
    const j = r.judgment;
    const before = { price: r.listing.price.value, currency: 'USD', condition: r.listing.condition, sleeveCondition: r.listing.sleeveCondition, comments: r.listing.comments, allowOffers: r.listing.allowOffers, status: r.listing.status };
    const p: ListingProposal = {
      id: `prop-demo-${proposals.length + 1}`, kind: 'reprice', marketplace: 'discogs', createdAt: iso(asOf - rng.range(1, 20) * 3_600_000), status: 'pending',
      listingKey: r.key, lotId: r.lotId, title: `${r.listing.item.artist} — ${r.listing.item.title}`, before, after: { ...before, price: j.recommendedPrice! }, draft: null,
      netBefore: netAt(before.price, r.costBasis, DISCOGS_FEES), netAfter: netAt(j.recommendedPrice!, r.costBasis, DISCOGS_FEES),
      verdictBefore: j.verdict, verdictAfter: verdictAt(j.recommendedPrice!, j), judgmentId: j.id, revertOf: null, decidedAt: null, note: null, lastDryRun: null,
    };
    proposals.push(p);
    rows[rows.indexOf(r)] = { ...r, pendingProposalId: p.id };
  }

  const forSale = rows.filter((r) => r.listing.status === 'for-sale');
  const lastImport: ImportReport = {
    id: 'imp-demo', marketplace: 'discogs', at: iso(asOf - 2 * 3_600_000), listings: rows.length, pages: 1,
    byStatus: { 'for-sale': forSale.length, sold: rows.length - forSale.length },
    changes: forSale.slice(0, 3).map((r) => ({ kind: 'new' as const, key: r.key, title: `${r.listing.item.artist} — ${r.listing.item.title}`, before: null, after: `For Sale · ${r.listing.price.value.toFixed(2)} USD` })),
    matched: rows.filter((r) => r.lotId).length, needsCost: rows.filter((r) => !r.lotId && r.listing.status !== 'sold').length,
    orders: { seen: 0, newSales: 0, recordedToLots: 0, unmatched: 0, notes: ['Demo build: no orders are read.'] },
  };
  return { rows, judgments, proposals, signals, ownSales: [], lastImport };
}

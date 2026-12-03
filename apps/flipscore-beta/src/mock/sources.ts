/**
 * Demo data for the Sources page and source attribution. ALL FABRICATED.
 *
 * Your registry (drop_sources.json, if this copy has one) is shown as it is: every entry
 * disabled or manual, with no invented polls or events, so no real store is
 * ever shown with fake activity. The activity comes from three fictional
 * demo stores (.example domains, never fetched) and one fictional lead
 * source, attributed to some of the fabricated drops.
 */

import { localRegistryJson } from '../lib/localRegistry';
import { parseSourceRegistry } from '../lib/sources';
import type { DropSource, DropSourceRef, FilterDecision, ScoredDrop, SourceEvent, SourceEventKind, SourceStatus } from '../types';
import { createRng } from './rng';

const MIN = 60_000;
const HOUR = 60 * MIN;

const demoSource = (s: Omit<DropSource, 'tier' | 'type' | 'platformVerified' | 'notes' | 'artists'> & { notes: string }): DropSource => ({
  tier: 2, type: 'label_store', artists: ['demo'], platformVerified: true, ...s,
});

const SALTMARSH = demoSource({ id: 'demo-saltmarsh', name: 'Saltmarsh Music (demo store)', url: 'https://saltmarsh.example', method: 'shopify_json', pollMinutes: 15, enabled: true, notes: 'Fictional store for the demo build.' });
const KESTREL = demoSource({ id: 'demo-kestrel', name: 'Kestrel House Records (demo store)', url: 'https://kestrel-house.example', method: 'shopify_json', pollMinutes: 30, enabled: true, notes: 'Fictional store for the demo build: shown backing off after a 429.' });
const GRANGE = demoSource({ id: 'demo-grange', name: 'Grange Hall Shop (demo store)', url: 'https://grange-hall.example', method: 'shopify_json', pollMinutes: 30, enabled: true, notes: 'Fictional store for the demo build: shown auto-disabled after three 403s.' });
const NEWSLETTER = demoSource({ id: 'demo-newsletter', name: 'Label newsletters (demo leads)', url: 'https://newsletter.example', method: 'manual', pollMinutes: null, enabled: false, notes: 'Fictional lead source for the demo build.' });

const SAMPLE_FILTERED: FilterDecision[] = [
  { productId: 501, title: 'Static Bloom Tour Shirt', productType: 'Apparel', reason: 'merch: has clothing sizes' },
  { productId: 502, title: 'Bone Orchard CD', productType: 'CD', reason: 'other format: CD' },
  { productId: 503, title: 'Saltmarsh Vinyl Tote', productType: 'Accessories', reason: 'merch or bundle: "Tote" alongside a record term' },
  { productId: 504, title: 'Signal Fade 2LP + Hoodie Bundle', productType: 'Bundle', reason: 'merch or bundle: "Hoodie" alongside a record term' },
  { productId: 505, title: 'Holloway Youth Poster', productType: 'Poster', reason: 'no record term (looks like Poster)' },
  { productId: 506, title: 'Gift Card', productType: 'Gift Card', reason: 'no record term (looks like Gift Card)' },
  { productId: 507, title: 'Undertow Slipmat', productType: '', reason: 'merch ("Slipmat")' },
  { productId: 508, title: 'Rewind Forecast (Cassette)', productType: 'Cassette', reason: 'other format: cassette' },
];

export interface SourceDemo {
  statuses: SourceStatus[];
  events: SourceEvent[];
  /** Source attribution to graft onto the fabricated drops (monitor finds also take the store's name and URL). */
  dropSources: Record<string, { source: DropSourceRef; storeName?: string; storeUrl?: string }>;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function generateSourceDemo(drops: readonly ScoredDrop[], asOfIso: string, seed = 7): SourceDemo {
  const rng = createRng(seed);
  const asOf = Date.parse(asOfIso);
  const iso = (ms: number) => new Date(ms).toISOString();

  // Attribute about a third of the drops to the demo stores, one in ten to the lead source.
  const events: SourceEvent[] = [];
  const dropSources: SourceDemo['dropSources'] = {};
  let n = 0;
  const event = (src: DropSource, sd: ScoredDrop, kind: SourceEventKind, at: number, extra: Partial<SourceEvent> = {}): SourceEvent => {
    const productId = 4000 + (n % 500);
    const variantId = 80000 + n++;
    return {
      id: `evt-demo-${n}`, sourceId: src.id, sourceName: src.name, kind, detectedAt: iso(at), productId, variantId,
      productTitle: `${sd.drop.release.artist} - ${sd.drop.release.title}`, variantTitle: sd.drop.release.variant || 'Default Title',
      url: `${src.url}/products/${slug(sd.drop.release.title)}?variant=${variantId}`, price: sd.drop.retailPrice, previousPrice: null,
      available: sd.drop.status === 'live', dropId: sd.drop.id, ...extra,
    };
  };
  for (const sd of drops) {
    const roll = rng.next();
    const dropMs = Date.parse(sd.drop.dropTime);
    if (roll < 0.1) {
      dropSources[sd.drop.id] = {
        source: { sourceId: NEWSLETTER.id, sourceName: NEWSLETTER.name, via: 'lead', firstEvent: null, detectedAt: iso(Math.min(dropMs, asOf) - rng.range(2 * HOUR, 96 * HOUR)) },
      };
      continue;
    }
    if (roll > 0.45) continue;
    const src = rng.chance(0.75) ? SALTMARSH : KESTREL;
    const first = Math.min(dropMs, asOf) - rng.range(5 * MIN, 30 * HOUR);
    const firstKind: SourceEventKind = rng.chance(0.8) ? 'new_product' : 'new_variant';
    const firstEvent = event(src, sd, firstKind, first, { available: sd.drop.status !== 'upcoming' });
    events.push(firstEvent);
    // The monitor names a drop after the store it polled.
    dropSources[sd.drop.id] = {
      source: { sourceId: src.id, sourceName: src.name, via: 'monitor', firstEvent: firstKind, detectedAt: iso(first) },
      storeName: src.name,
      storeUrl: firstEvent.url,
    };
    if (sd.drop.status === 'sold-out') {
      events.push(event(src, sd, 'sold_out', Math.min(asOf, dropMs + rng.range(20 * MIN, 30 * HOUR)), { available: false }));
      if (rng.chance(0.3)) events.push(event(src, sd, 'back_in_stock', Math.min(asOf - MIN, dropMs + rng.range(31 * HOUR, 60 * HOUR)), { available: true }));
    } else if (rng.chance(0.25)) {
      const prev = Math.round((sd.drop.retailPrice - rng.pick([2, 3, 5])) * 100) / 100;
      events.push(event(src, sd, 'price_change', Math.min(asOf - MIN, first + rng.range(HOUR, 20 * HOUR)), { previousPrice: prev }));
    }
  }
  events.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  const countFor = (id: string) => events.filter((e) => e.sourceId === id).length;

  const demoStatuses: SourceStatus[] = [
    {
      source: SALTMARSH, health: 'ok', healthNote: '212 products, 64 vinyl.', demo: true,
      lastPollAt: iso(asOf - 6 * MIN), lastOkAt: iso(asOf - 6 * MIN), nextPollAt: iso(asOf + 11 * MIN),
      consecutiveBlocks: 0, eventsFound: countFor(SALTMARSH.id), verification: null,
      lastPoll: { at: iso(asOf - 6 * MIN), pages: 1, products: 212, vinylProducts: 64, events: 1, baseline: false, truncated: false, filteredOut: SAMPLE_FILTERED },
    },
    {
      source: KESTREL, health: 'backing-off', healthNote: 'HTTP 429 on feed page 1. Block 1 of 3 before auto-disable.', demo: true,
      lastPollAt: iso(asOf - 22 * MIN), lastOkAt: iso(asOf - 3 * HOUR), nextPollAt: iso(asOf + 41 * MIN),
      consecutiveBlocks: 1, eventsFound: countFor(KESTREL.id), verification: null,
      lastPoll: { at: iso(asOf - 3 * HOUR), pages: 1, products: 88, vinylProducts: 71, events: 0, baseline: false, truncated: false, filteredOut: SAMPLE_FILTERED.slice(0, 3) },
    },
    {
      source: GRANGE, health: 'blocked', healthNote: 'Auto-disabled: 3 blocks in a row (last: HTTP 403 on robots.txt). Check the store, then clear the block to resume.', demo: true,
      lastPollAt: iso(asOf - 26 * HOUR), lastOkAt: iso(asOf - 4 * 24 * HOUR), nextPollAt: null,
      consecutiveBlocks: 3, eventsFound: 0, verification: null, lastPoll: null,
    },
    {
      source: NEWSLETTER, health: 'manual', healthNote: 'Manual: never fetched. Add leads by hand.', demo: true,
      lastPollAt: null, lastOkAt: null, nextPollAt: null, consecutiveBlocks: 0, eventsFound: 0, verification: null, lastPoll: null,
    },
  ];

  // The real registry, exactly as shipped: nothing enabled, nothing polled.
  const real: SourceStatus[] = (localRegistryJson ? parseSourceRegistry(localRegistryJson) : []).map((source) => ({
    source,
    health: source.method === 'shopify_json' ? (source.enabled ? 'waiting' : 'disabled') : 'manual',
    healthNote:
      source.method !== 'shopify_json'
        ? `${source.method === 'announcement_only' ? 'Announcement-only' : 'Manual'}: never fetched. Add leads by hand.`
        : 'Disabled in drop_sources.json. Nothing is ever polled in the demo build.',
    lastPollAt: null, lastOkAt: null, nextPollAt: null, consecutiveBlocks: 0, eventsFound: 0, lastPoll: null, verification: null,
  }));

  return { statuses: [...demoStatuses, ...real], events, dropSources };
}

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { diffSnapshots, takeSnapshot, type Snapshot } from './shopifyDiff';
import { NotAShopifyFeed, parseProductsPage } from './shopifyFeed';

const raw = (name: string) => readFileSync(new URL(`./fixtures/shopify/${name}`, import.meta.url), 'utf8');
const snap1 = takeSnapshot(parseProductsPage(raw('poll-1.json')), '2026-12-01T10:00:00.000Z');
const snap2 = takeSnapshot(parseProductsPage(raw('poll-2.json')), '2026-12-01T10:20:00.000Z');

describe('feed parsing', () => {
  it('reads the storefront feed shape (string prices, tag arrays, availability)', () => {
    const p = parseProductsPage(raw('poll-1.json'))[0]!;
    expect(p).toMatchObject({ id: 7001, handle: 'bone-orchard-black-ice', vendor: 'Saltmarsh Music', productType: 'Vinyl', tags: ['LP', 'Saint Marrow', 'vinyl'] });
    expect(p.variants[0]).toMatchObject({ id: 9001, price: 36.98, available: true });
  });

  it('rejects things that are not a product feed', () => {
    expect(() => parseProductsPage('<html><body>Checking your browser…</body></html>')).toThrow(NotAShopifyFeed);
    expect(() => parseProductsPage('<html>')).toThrow(/HTML page/);
    expect(() => parseProductsPage('{"items": []}')).toThrow(/no "products" array/);
  });
});

describe('snapshot diffing', () => {
  it('treats the first poll as the baseline: no events', () => {
    expect(diffSnapshots(null, snap1)).toEqual([]);
  });

  it('finds exactly the five vinyl changes between the fixture polls', () => {
    const events = diffSnapshots(snap1, snap2);
    const summary = events.map((e) => `${e.kind} ${e.productId}/${e.variantId}`).sort();
    expect(summary).toEqual([
      'back_in_stock 7002/9011',
      'new_product 7015/9151',
      'new_variant 7007/9073',
      'price_change 7001/9001',
      'sold_out 7007/9071',
    ]);
  });

  it('carries the details an alert needs', () => {
    const events = diffSnapshots(snap1, snap2);
    expect(events.find((e) => e.kind === 'price_change')).toMatchObject({
      productTitle: 'Saint Marrow - Bone Orchard (Black Ice Vinyl)', handle: 'bone-orchard-black-ice', price: 39.98, previousPrice: 36.98, available: true,
    });
    expect(events.find((e) => e.kind === 'new_variant')).toMatchObject({ variantTitle: 'Gold', price: 34.99, previousPrice: null });
  });

  it('ignores non-vinyl changes: CD price, merch price, removed CD, new hoodie', () => {
    const ids = diffSnapshots(snap1, snap2).map((e) => e.productId);
    for (const id of [7003, 7004, 7016]) expect(ids).not.toContain(id);
    expect(ids.filter((id) => id === 7002)).toHaveLength(1); // the vinyl variant only, not the CD price change
  });

  it('emits nothing when nothing changed', () => {
    expect(diffSnapshots(snap1, snap1)).toEqual([]);
  });

  it('keeps every product in the snapshot, vinyl or not', () => {
    expect(snap1.products['7003']).toMatchObject({ title: 'Static Bloom Tour Shirt', vinylVariantIds: [] });
    expect(Object.keys(snap1.products)).toHaveLength(13);
  });

  it('does not report a product as new just because the filter started accepting it', () => {
    const before: Snapshot = { ...snap1, products: { ...snap1.products, '7009': { ...snap1.products['7009']!, vinylVariantIds: [] } } };
    const after: Snapshot = { ...snap1, products: { ...snap1.products, '7009': { ...snap1.products['7009']!, vinylVariantIds: [9091] } } };
    expect(diffSnapshots(before, after)).toEqual([]);
  });

  it('ignores sub-cent price noise', () => {
    const p = snap1.products['7001']!;
    const after: Snapshot = {
      ...snap1,
      products: { ...snap1.products, '7001': { ...p, variants: { '9001': { ...p.variants['9001']!, price: 36.984 } } } },
    };
    expect(diffSnapshots(snap1, after)).toEqual([]);
  });
});

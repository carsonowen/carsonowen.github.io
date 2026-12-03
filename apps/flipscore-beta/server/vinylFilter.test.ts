import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseProductsPage, type ShopifyProduct } from './shopifyFeed';
import { classifyProduct } from './vinylFilter';

const fixture = (name: string) => parseProductsPage(readFileSync(new URL(`./fixtures/shopify/${name}`, import.meta.url), 'utf8'));
const byId = (products: ShopifyProduct[]) => new Map(products.map((p) => [p.id, p]));
const poll1 = byId(fixture('poll-1.json'));
const verdict = (id: number) => classifyProduct(poll1.get(id)!);

describe('vinyl filter on the fixture feed', () => {
  it.each([
    [7001, [9001], 'product_type "Vinyl"'],
    [7002, [9011], 'format picker: only the Vinyl variant, not CD or Cassette'],
    [7007, [9071, 9072], '"vinyl" only in the tags, colour variants'],
    [7008, [9081], '7" single'],
    [7011, [9111], 'artist "Cassette Weather" is not a cassette'],
    [7012, [9121], 'test pressing'],
  ])('keeps %i → variants %j (%s)', (id, variants) => {
    const v = verdict(id);
    expect(v.keep).toBe(true);
    expect(v.vinylVariantIds).toEqual(variants);
  });

  it.each([
    [7003, /clothing sizes/],
    [7004, /other format: CD/],
    [7005, /merch or bundle: "Tote"/],
    [7006, /merch or bundle: "Hoodie"/],
    [7009, /no record term \(looks like Poster\)/],
    [7013, /no record term \(looks like Gift Card\)/],
    [7014, /merch \("Slipmat"\)/],
  ])('filters out %i with a reason (%s)', (id, reason) => {
    const v = verdict(id);
    expect(v.keep).toBe(false);
    expect(v.vinylVariantIds).toEqual([]);
    expect(v.reason).toMatch(reason);
  });

  it('accounts for every product in the fixture', () => {
    const kept = [...poll1.values()].filter((p) => classifyProduct(p).keep).map((p) => p.id);
    expect(kept.sort()).toEqual([7001, 7002, 7007, 7008, 7011, 7012]);
  });
});

describe('vinyl filter edge cases', () => {
  const product = (over: Partial<ShopifyProduct>): ShopifyProduct => ({
    id: 1, title: 'Untitled', handle: 'x', bodyHtml: '', vendor: '', productType: '', tags: [], publishedAt: null, options: [],
    variants: [{ id: 11, title: 'Default Title', option1: 'Default Title', option2: null, option3: null, price: 30, available: true }],
    ...over,
  });

  it('does not treat album titles with merch-ish words as merch', () => {
    expect(classifyProduct(product({ title: 'Moth Parade - Seven Rings LP' })).keep).toBe(true);
    expect(classifyProduct(product({ title: 'Toys in the Attic (Clear Vinyl)' })).keep).toBe(true);
  });

  it('rejects a product that is both CD and LP with no format picker', () => {
    expect(classifyProduct(product({ title: 'Undertow (CD + LP)' })).reason).toMatch(/bundle: record \+ CD/);
  });

  it('picks vinyl variants out of a two-option picker', () => {
    const v = classifyProduct(product({
      title: 'Glass Antlers - Deer in Static',
      variants: [
        { id: 1, title: 'Vinyl / Sea Glass', option1: 'Vinyl', option2: 'Sea Glass', option3: null, price: 32, available: true },
        { id: 2, title: 'Vinyl / Black', option1: 'Vinyl', option2: 'Black', option3: null, price: 28, available: true },
        { id: 3, title: 'CD / Standard', option1: 'CD', option2: 'Standard', option3: null, price: 14, available: true },
      ],
    }));
    expect(v.vinylVariantIds).toEqual([1, 2]);
  });

  it('drops non-record variants from an otherwise vinyl product', () => {
    const v = classifyProduct(product({
      title: 'Ruth Calloway - Velvet Ledger LP',
      variants: [
        { id: 1, title: 'Standard', option1: 'Standard', option2: null, option3: null, price: 30, available: true },
        { id: 2, title: 'Digital Album', option1: 'Digital Album', option2: null, option3: null, price: 10, available: true },
      ],
    }));
    expect(v.vinylVariantIds).toEqual([1]);
  });

  it('recognises common format spellings', () => {
    for (const title of ['Album 2xLP', 'Album 2-LP', 'Album (12" Single)', 'Album 10-inch', 'Album Picture Disc', 'Album 45 RPM', 'Album Double Album']) {
      expect(classifyProduct(product({ title })).keep, title).toBe(true);
    }
    for (const title of ['Album Cassette', 'Album Digital Download', 'Album Blu-ray']) {
      expect(classifyProduct(product({ title })).keep, title).toBe(false);
    }
  });
});

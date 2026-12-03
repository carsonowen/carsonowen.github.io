/**
 * Snapshots of a store feed and the difference between two of them. Pure.
 *
 * Snapshots keep every product (vinyl or not), so tuning the vinyl filter
 * later doesn't make old products look new. Events are only emitted for
 * vinyl variants.
 */

import type { SourceEventKind } from '../src/types';
import type { ShopifyProduct } from './shopifyFeed';
import { classifyProduct } from './vinylFilter';

export interface SnapshotVariant {
  readonly title: string;
  readonly price: number;
  readonly available: boolean;
}

export interface SnapshotProduct {
  readonly title: string;
  readonly handle: string;
  readonly vinylVariantIds: readonly number[];
  readonly variants: Readonly<Record<string, SnapshotVariant>>;
}

export interface Snapshot {
  readonly takenAt: string;
  readonly products: Readonly<Record<string, SnapshotProduct>>;
}

export interface DiffEvent {
  readonly kind: SourceEventKind;
  readonly productId: number;
  readonly variantId: number;
  readonly productTitle: string;
  readonly variantTitle: string;
  readonly handle: string;
  readonly price: number;
  readonly previousPrice: number | null;
  readonly available: boolean;
}

export function takeSnapshot(products: readonly ShopifyProduct[], takenAt: string): Snapshot {
  const out: Record<string, SnapshotProduct> = {};
  for (const p of products) {
    const verdict = classifyProduct(p);
    out[String(p.id)] = {
      title: p.title,
      handle: p.handle,
      vinylVariantIds: verdict.vinylVariantIds,
      variants: Object.fromEntries(p.variants.map((v) => [String(v.id), { title: v.title, price: v.price, available: v.available }])),
    };
  }
  return { takenAt, products: out };
}

/** Prices within a cent are the same price. */
const samePrice = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * What changed between two snapshots, for vinyl variants only.
 * `prev === null` is the first poll: the baseline, so no events.
 */
export function diffSnapshots(prev: Snapshot | null, next: Snapshot): DiffEvent[] {
  if (!prev) return [];
  const events: DiffEvent[] = [];
  for (const [pid, p] of Object.entries(next.products)) {
    const before = prev.products[pid];
    for (const vid of p.vinylVariantIds) {
      const v = p.variants[String(vid)];
      if (!v) continue;
      const base = {
        productId: Number(pid), variantId: vid, productTitle: p.title, variantTitle: v.title, handle: p.handle,
        price: v.price, available: v.available,
      };
      const old = before?.variants[String(vid)];
      if (!before) {
        events.push({ ...base, kind: 'new_product', previousPrice: null });
        continue;
      }
      if (!old) {
        events.push({ ...base, kind: 'new_variant', previousPrice: null });
        continue;
      }
      if (!old.available && v.available) events.push({ ...base, kind: 'back_in_stock', previousPrice: null });
      if (old.available && !v.available) events.push({ ...base, kind: 'sold_out', previousPrice: null });
      if (!samePrice(old.price, v.price)) events.push({ ...base, kind: 'price_change', previousPrice: old.price });
    }
  }
  return events;
}

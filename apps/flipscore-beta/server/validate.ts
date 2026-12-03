/** Hand-rolled validation for request bodies. Throws ValidationError. */

import type { DropPatch, ListingCostInput, LotPatch, NewDrop, NewLot, NewSale } from '../src/data/inputs';
import type { DropStatus, ListingDraft, MarketplaceId, MediaGrade, Platform, PurchaseLimit, PurchaseLimitScope, Release, SleeveGrade } from '../src/types';
import { GRADE_LABEL, MEDIA_GRADES, SLEEVE_GRADES } from '../src/lib/grades';

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

type Obj = Record<string, unknown>;

const obj = (v: unknown, name: string): Obj => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ValidationError(`${name} must be an object`);
  return v as Obj;
};
export const str = (v: unknown, name: string, { max = 500, allowEmpty = false } = {}): string => {
  if (typeof v !== 'string') throw new ValidationError(`${name} must be a string`);
  const s = v.trim();
  if (!allowEmpty && !s) throw new ValidationError(`${name} is required`);
  if (s.length > max) throw new ValidationError(`${name} is too long`);
  return s;
};
const money = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100_000) throw new ValidationError(`${name} must be a dollar amount`);
  return Math.round(v * 100) / 100;
};
const int = (v: unknown, name: string, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ValidationError(`${name} must be a whole number from ${min} to ${max}`);
  return v;
};
const isoDate = (v: unknown, name: string): string => {
  const s = str(v, name, { max: 40 });
  if (Number.isNaN(Date.parse(s))) throw new ValidationError(`${name} must be a date`);
  return new Date(s).toISOString();
};
const oneOf = <T extends string>(v: unknown, name: string, options: readonly T[]): T => {
  if (typeof v !== 'string' || !options.includes(v as T)) throw new ValidationError(`${name} must be one of ${options.join(', ')}`);
  return v as T;
};
const nullable = <T>(v: unknown, f: (v: unknown) => T): T | null => (v === null || v === undefined ? null : f(v));

const PLATFORMS = ['discogs', 'ebay'] as const satisfies readonly Platform[];
const STATUSES = ['upcoming', 'live', 'sold-out'] as const satisfies readonly DropStatus[];
const SCOPES = ['order', 'customer', 'household', 'account'] as const satisfies readonly PurchaseLimitScope[];

export function release(v: unknown): Release {
  const o = obj(v, 'release');
  return {
    artist: str(o.artist, 'artist', { max: 200 }),
    title: str(o.title, 'title', { max: 300 }),
    label: str(o.label ?? '', 'label', { max: 200, allowEmpty: true }),
    variant: str(o.variant ?? '', 'variant', { max: 300, allowEmpty: true }),
    pressingSize: nullable(o.pressingSize, (x) => int(x, 'pressingSize', 1, 1_000_000)),
    releaseDate: (o.releaseDate ? isoDate(o.releaseDate, 'releaseDate') : new Date().toISOString()).slice(0, 10),
    discogsReleaseId: nullable(o.discogsReleaseId, (x) => int(x, 'discogsReleaseId', 1, 1e10)),
    discogsMasterId: nullable(o.discogsMasterId, (x) => int(x, 'discogsMasterId', 1, 1e10)),
  };
}

export function purchaseLimit(v: unknown): PurchaseLimit | null {
  if (v === null || v === undefined) return null;
  const o = obj(v, 'purchaseLimit');
  return {
    max: int(o.max, 'purchase limit', 1, 100),
    scope: oneOf(o.scope, 'limit scope', SCOPES),
    source: oneOf(o.source ?? 'manual', 'limit source', ['parsed', 'manual'] as const),
    evidence: nullable(o.evidence, (x) => str(x, 'limit evidence', { max: 300, allowEmpty: true })),
  };
}

export function newDrop(v: unknown): NewDrop {
  const o = obj(v, 'drop');
  const url = str(o.storeUrl ?? '', 'storeUrl', { max: 2000, allowEmpty: true });
  if (url && !/^https?:\/\//i.test(url)) throw new ValidationError('storeUrl must be an http(s) URL');
  return {
    release: release(o.release),
    retailPrice: money(o.retailPrice, 'retailPrice'),
    storeName: str(o.storeName, 'storeName', { max: 200 }),
    storeUrl: url,
    dropTime: isoDate(o.dropTime, 'dropTime'),
    status: oneOf(o.status, 'status', STATUSES),
    purchaseLimit: purchaseLimit(o.purchaseLimit),
    leadSourceId: nullable(o.leadSourceId, (x) => str(x, 'leadSourceId', { max: 100 })),
  };
}

export function dropPatch(v: unknown): DropPatch {
  const o = obj(v, 'patch');
  const p: DropPatch = {};
  if ('retailPrice' in o) p.retailPrice = money(o.retailPrice, 'retailPrice');
  if ('storeName' in o) p.storeName = str(o.storeName, 'storeName', { max: 200 });
  if ('dropTime' in o) p.dropTime = isoDate(o.dropTime, 'dropTime');
  if ('status' in o) p.status = oneOf(o.status, 'status', STATUSES);
  if ('purchaseLimit' in o) p.purchaseLimit = purchaseLimit(o.purchaseLimit);
  if ('release' in o) {
    const r = obj(o.release, 'release');
    const out: { -readonly [K in keyof Release]?: Release[K] } = {};
    if ('artist' in r) out.artist = str(r.artist, 'artist', { max: 200 });
    if ('title' in r) out.title = str(r.title, 'title', { max: 300 });
    if ('label' in r) out.label = str(r.label, 'label', { max: 200, allowEmpty: true });
    if ('variant' in r) out.variant = str(r.variant, 'variant', { max: 300, allowEmpty: true });
    if ('pressingSize' in r) out.pressingSize = nullable(r.pressingSize, (x) => int(x, 'pressingSize', 1, 1_000_000));
    if ('discogsReleaseId' in r) out.discogsReleaseId = nullable(r.discogsReleaseId, (x) => int(x, 'discogsReleaseId', 1, 1e10));
    if ('discogsMasterId' in r) out.discogsMasterId = nullable(r.discogsMasterId, (x) => int(x, 'discogsMasterId', 1, 1e10));
    p.release = out;
  }
  return p;
}

export function newLot(v: unknown): NewLot {
  const o = obj(v, 'lot');
  return {
    release: release(o.release),
    quantity: int(o.quantity, 'quantity', 1, 10_000),
    unitCost: money(o.unitCost, 'unitCost'),
    purchaseDate: isoDate(o.purchaseDate, 'purchaseDate'),
    platform: oneOf(o.platform, 'platform', PLATFORMS),
    listedPrice: nullable(o.listedPrice, (x) => money(x, 'listedPrice')),
    dropId: nullable(o.dropId, (x) => str(x, 'dropId', { max: 100 })),
  };
}

export function lotPatch(v: unknown): LotPatch {
  const o = obj(v, 'patch');
  const p: LotPatch = {};
  if ('quantity' in o) p.quantity = int(o.quantity, 'quantity', 1, 10_000);
  if ('unitCost' in o) p.unitCost = money(o.unitCost, 'unitCost');
  if ('platform' in o) p.platform = oneOf(o.platform, 'platform', PLATFORMS);
  if ('listedPrice' in o) p.listedPrice = nullable(o.listedPrice, (x) => money(x, 'listedPrice'));
  if ('purchaseDate' in o) p.purchaseDate = isoDate(o.purchaseDate, 'purchaseDate');
  return p;
}

export function newSale(v: unknown): NewSale {
  const o = obj(v, 'sale');
  return {
    quantity: int(o.quantity, 'quantity', 1, 10_000),
    unitPrice: money(o.unitPrice, 'unitPrice'),
    shippingChargedPerUnit: money(o.shippingChargedPerUnit ?? 0, 'shippingChargedPerUnit'),
    platform: oneOf(o.platform, 'platform', PLATFORMS),
    date: isoDate(o.date, 'date'),
  };
}

// --- Marketplace listings ------------------------------------------------------------

const MARKETPLACES = ['discogs', 'ebay', 'stockx'] as const satisfies readonly MarketplaceId[];

export function mediaGrade(v: unknown): MediaGrade {
  if (typeof v !== 'string' || !(MEDIA_GRADES as readonly string[]).includes(v)) {
    throw new ValidationError(`media condition must be one of ${MEDIA_GRADES.map((g) => GRADE_LABEL[g]).join(', ')}`);
  }
  return v as MediaGrade;
}

export function sleeveGrade(v: unknown): SleeveGrade | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !(SLEEVE_GRADES as readonly string[]).includes(v)) {
    throw new ValidationError(`sleeve condition must be one of ${SLEEVE_GRADES.map((g) => GRADE_LABEL[g]).join(', ')}`);
  }
  return v as SleeveGrade;
}

/** A listing price: positive, at most two decimals. */
const price = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 100_000) throw new ValidationError(`${name} must be a positive amount`);
  if (Math.abs(Math.round(v * 100) - v * 100) > 1e-6) throw new ValidationError(`${name} can have at most two decimals`);
  return Math.round(v * 100) / 100;
};

export const optionalPrice = (v: unknown): number | null => (v === null || v === undefined ? null : price(v, 'price'));

export function listingDraft(v: unknown): ListingDraft {
  const o = obj(v, 'draft');
  return {
    marketplace: oneOf(o.marketplace ?? 'discogs', 'marketplace', MARKETPLACES),
    lotId: str(o.lotId, 'lotId', { max: 100 }),
    itemId: str(o.itemId, 'itemId', { max: 40 }),
    condition: mediaGrade(o.condition),
    sleeveCondition: sleeveGrade(o.sleeveCondition),
    price: price(o.price, 'price'),
    currency: oneOf(o.currency ?? 'USD', 'currency', ['USD'] as const),
    comments: str(o.comments ?? '', 'comments', { max: 2000, allowEmpty: true }),
    allowOffers: o.allowOffers === true,
    // Draft unless "for-sale" is asked for explicitly.
    status: o.status === 'for-sale' ? 'for-sale' : 'draft',
  };
}

export function listingCost(v: unknown): ListingCostInput {
  const o = obj(v, 'cost');
  if (!Array.isArray(o.keys) || o.keys.length === 0 || o.keys.length > 500) throw new ValidationError('keys must be a list of listings');
  return {
    keys: o.keys.map((k, i) => str(k, `keys[${i}]`, { max: 100 })),
    unitCost: money(o.unitCost, 'unitCost'),
    inboundShipping: money(o.inboundShipping ?? 0, 'inboundShipping'),
    purchaseDate: isoDate(o.purchaseDate, 'purchaseDate'),
  };
}

export function idList(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 200) throw new ValidationError('ids must be a non-empty list');
  return v.map((x, i) => str(x, `ids[${i}]`, { max: 100 }));
}

/**
 * Test double for api.discogs.com, serving the fixtures in this folder.
 * Records every request (method, URL, headers, body). Never touches the network.
 */

import type { FetchLike } from '../../httpClient';
import inventory1 from './inventory-page-1.json';
import inventory2 from './inventory-page-2.json';
import market from './market.json';
import orders from './orders-page-1.json';
import fee49 from './fee-49.00-USD.json';
import created from './create-listing-201.json';
import type { RawListing } from '../../marketplace/discogs/adapter';

export interface RecordedCall {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface FakeDiscogsOptions {
  /** Change the listings Discogs returns (applied to a fresh copy each request). */
  listings?: (all: RawListing[]) => RawListing[];
  /** Override any response by path (without query), e.g. to return 429. */
  override?: (method: string, path: string, url: string) => Response | null;
  /** Fee endpoint answer. Default: the fixture for 49.00, else 9% of the price. */
  fee?: (price: number) => number;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export function fakeDiscogs(opts: FakeDiscogsOptions = {}) {
  const calls: RecordedCall[] = [];
  /** Live state of listings, so a POST edit shows up in the next GET. */
  const edits = new Map<number, Partial<RawListing>>();
  let transform = opts.listings ?? ((x: RawListing[]) => x);

  const allListings = (): RawListing[] => {
    const base = transform(clone([...(inventory1.listings as RawListing[]), ...(inventory2.listings as RawListing[])]));
    return base.map((l) => ({ ...l, ...(edits.get(l.id) ?? {}) }));
  };

  const impl: FetchLike = async (input, init) => {
    const url = new URL(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
    calls.push({ method, url: input, path: url.pathname, headers, body });

    const o = opts.override?.(method, url.pathname, input);
    if (o) return o;
    const m = /^\/marketplace\/(price_suggestions|stats)\/(\d+)$/.exec(url.pathname) ?? /^\/(releases)\/(\d+)$/.exec(url.pathname);
    if (method === 'GET' && m) {
      const entry = (market as unknown as Record<string, Record<string, unknown> | undefined>)[m[2]!];
      if (!entry) return json({ message: 'Release not found.' }, 404);
      if (m[1] === 'price_suggestions') {
        const err = entry.price_suggestions_error as { status: number; body: unknown } | undefined;
        return err ? json(err.body, err.status) : json(entry.price_suggestions);
      }
      return json(m[1] === 'stats' ? entry.stats : entry.release);
    }
    if (method === 'GET' && /^\/users\/[^/]+\/inventory$/.test(url.pathname)) {
      const page = Number(url.searchParams.get('page') ?? 1);
      const all = allListings();
      const per = Number(url.searchParams.get('per_page') ?? 50);
      const pages = Math.max(1, Math.ceil(all.length / per));
      const tmpl = page === 1 ? inventory1 : inventory2;
      return json({ pagination: { ...tmpl.pagination, page, pages, items: all.length, per_page: per }, listings: all.slice((page - 1) * per, page * per) });
    }
    const one = /^\/marketplace\/listings\/(\d+)$/.exec(url.pathname);
    if (one && method === 'GET') {
      const l = allListings().find((x) => x.id === Number(one[1]));
      return l ? json(l) : json({ message: 'Listing not found.' }, 404);
    }
    if (one && method === 'POST') {
      const b = body as { price: number; condition: string; comments: string; allow_offers: boolean };
      edits.set(Number(one[1]), { ...(edits.get(Number(one[1])) ?? {}), price: { value: b.price, currency: 'USD' }, condition: b.condition, comments: b.comments, allow_offers: b.allow_offers });
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && url.pathname === '/marketplace/listings') return json(created, 201);
    const fee = /^\/marketplace\/fee\/([\d.]+)\/([A-Z]{3})$/.exec(url.pathname);
    if (method === 'GET' && fee) {
      const p = Number(fee[1]);
      const value = opts.fee ? opts.fee(p) : p === 49 ? fee49.value : Math.round(p * 0.09 * 100) / 100;
      return json({ value, currency: fee[2] });
    }
    if (method === 'GET' && url.pathname === '/marketplace/orders') return json(orders);
    return json({ message: 'The requested resource was not found.' }, 404);
  };

  return {
    impl,
    calls,
    /** Simulate a change made on Discogs itself (e.g. you repriced by hand). */
    editOnDiscogs(id: number, patch: Partial<RawListing>) {
      edits.set(id, { ...(edits.get(id) ?? {}), ...patch });
    },
    setListings(t: (all: RawListing[]) => RawListing[]) {
      transform = t;
    },
    writes: () => calls.filter((c) => c.method !== 'GET'),
  };
}

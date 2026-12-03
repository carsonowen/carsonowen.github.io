/**
 * The API's routes over FlipService, independent of HTTP: (method, path, body)
 * in, (status, data) out. Node mounts it as a (req, res) handler (./api.ts);
 * the browser build calls it inside a Web Worker (./browser/worker.ts).
 */

import { Conflict, NotFound, TooSoon, type FlipService } from './service';
import * as v from './validate';

export interface RouteResult {
  status: number;
  data: unknown;
}
export type Router = (method: string, pathWithQuery: string, body: unknown) => Promise<RouteResult>;

type Handler = (ctx: { params: Record<string, string>; query: URLSearchParams; body: unknown }) => unknown | Promise<unknown>;
type Route = { method: string; pattern: RegExp; keys: string[]; handler: Handler };

function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, k: string) => (keys.push(k), '([^/]+)'))}$`);
  return { method, pattern, keys, handler };
}

function routes(s: FlipService): Route[] {
  const body = (b: unknown) => (b && typeof b === 'object' ? (b as Record<string, unknown>) : {});
  return [
    route('GET', '/api/status', () => s.status()),

    route('GET', '/api/drops', () => s.listDrops()),
    route('POST', '/api/drops/import', ({ body: b }) => s.importDrop(String(body(b).url ?? ''))),
    route('POST', '/api/drops', ({ body: b }) => s.createDrop(v.newDrop(b))),
    route('GET', '/api/drops/:id', ({ params }) => s.getDrop(params.id!)),
    route('PATCH', '/api/drops/:id', ({ params, body: b }) => s.updateDrop(params.id!, v.dropPatch(b))),
    route('POST', '/api/drops/:id/rescore', ({ params }) => s.rescore(params.id!)),

    route('GET', '/api/sources', () => s.listSources()),
    route('GET', '/api/sources/events', ({ query }) =>
      s.listSourceEvents({ sourceId: query.get('source') ?? undefined, dropId: query.get('drop') ?? undefined, limit: Number(query.get('limit') ?? 200) || 200 })),
    route('POST', '/api/sources/:id/poll', ({ params }) => s.pollSourceNow(params.id!)),
    route('POST', '/api/sources/:id/clear-block', ({ params }) => s.clearSourceBlock(params.id!)),

    route('GET', '/api/discogs/search', ({ query }) => s.searchDiscogs(query.get('q') ?? '')),
    route('GET', '/api/discogs/resolve', ({ query }) => s.resolveDiscogs(query.get('url') ?? '')),

    route('GET', '/api/inventory', () => s.listLots()),
    route('POST', '/api/inventory', ({ body: b }) => s.addLot(v.newLot(b))),
    route('PATCH', '/api/inventory/:id', ({ params, body: b }) => s.updateLot(params.id!, v.lotPatch(b))),
    route('DELETE', '/api/inventory/:id', ({ params }) => (s.deleteLot(params.id!), { ok: true })),
    route('POST', '/api/inventory/:id/sales', ({ params, body: b }) => s.recordSale(params.id!, v.newSale(b))),
    route('DELETE', '/api/inventory/:id/sales/:saleId', ({ params }) => s.deleteSale(params.id!, params.saleId!)),
    route('GET', '/api/valuations', () => s.valuations()),

    route('GET', '/api/listings/status', () => s.marketplaceStatus()),
    route('GET', '/api/listings', () => s.listListings()),
    route('POST', '/api/listings/import', () => s.importListings()),
    route('POST', '/api/listings/cost', ({ body: b }) => s.setListingCost(v.listingCost(b))),
    route('GET', '/api/listings/judgments', () => s.listJudgments()),
    route('GET', '/api/listings/proposals', () => s.listProposals()),
    route('POST', '/api/listings/proposals', ({ body: b }) => s.proposeListing(v.listingDraft(b))),
    route('POST', '/api/listings/proposals/approve', ({ body: b }) => s.approveProposals(v.idList(body(b).ids))),
    route('POST', '/api/listings/proposals/:id/reject', ({ params }) => s.rejectProposal(params.id!)),
    route('GET', '/api/listings/writes', () => s.listWrites()),
    route('POST', '/api/listings/writes/:id/revert', ({ params }) => s.proposeRevert(params.id!)),
    route('POST', '/api/listings/draft-preview', ({ body: b }) => s.previewDraft(v.str(body(b).lotId, 'lotId', { max: 100 }), v.mediaGrade(body(b).condition))),
    route('GET', '/api/listings/:key', ({ params }) => s.getListing(params.key!)),
    route('POST', '/api/listings/:key/reprice', ({ params, body: b }) => s.proposeReprice(params.key!, v.optionalPrice(body(b).price))),

    route('GET', '/api/predictions', () => s.listPredictions()),
    route('POST', '/api/predictions/resolve', () => s.resolveDue()),
    route('POST', '/api/predictions/:id/outcome', ({ params, body: b }) => s.appendOutcome(params.id!, body(b).outcome as never)),
  ];
}

export function createRouter(service: FlipService, log: (msg: string, e: unknown) => void = (m, e) => console.error(m, e)): Router {
  const table = routes(service);
  return async (method, pathWithQuery, body) => {
    const url = new URL(pathWithQuery, 'http://localhost');
    const match = table
      .map((r) => ({ r, m: method === r.method ? r.pattern.exec(url.pathname) : null }))
      .find((x) => x.m);
    if (!match) return { status: 404, data: { error: `no route for ${method} ${url.pathname}` } };
    try {
      const params = Object.fromEntries(match.r.keys.map((k, i) => [k, decodeURIComponent(match.m![i + 1]!)]));
      const data = await match.r.handler({ params, query: url.searchParams, body });
      return { status: 200, data: data ?? null };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof v.ValidationError) return { status: 400, data: { error: message } };
      if (e instanceof NotFound) return { status: 404, data: { error: message } };
      if (e instanceof TooSoon) return { status: 429, data: { error: message } };
      if (e instanceof Conflict || /outcome already recorded|immutable/.test(message)) return { status: 409, data: { error: message } };
      log(`[api] ${method} ${url.pathname}`, e);
      return { status: 502, data: { error: message } };
    }
  };
}

/**
 * The drop-source registry (drop_sources.json): parsing and validation. Pure,
 * so the server and the demo build read the file the same way.
 */

import type { DropSource, SourceMethod } from '../types';

/** No source is polled more often than this, whatever the file says. */
export const MIN_POLL_MINUTES = 5;

const METHODS: readonly SourceMethod[] = ['shopify_json', 'announcement_only', 'manual'];

export class RegistryError extends Error {
  constructor(message: string) {
    super(`drop_sources.json: ${message}`);
    this.name = 'RegistryError';
  }
}

type Obj = Record<string, unknown>;

function parseOne(raw: unknown, index: number): DropSource {
  if (!raw || typeof raw !== 'object') throw new RegistryError(`sources[${index}] is not an object`);
  const o = raw as Obj;
  const where = `sources[${index}]${typeof o.id === 'string' ? ` (${o.id})` : ''}`;
  const str = (k: string) => {
    if (typeof o[k] !== 'string' || !(o[k] as string).trim()) throw new RegistryError(`${where}.${k} must be a non-empty string`);
    return (o[k] as string).trim();
  };
  const id = str('id');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new RegistryError(`${where}.id must be lowercase letters, digits and dashes`);
  const url = str('url');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RegistryError(`${where}.url is not a URL`);
  }
  if (parsed.protocol !== 'https:') throw new RegistryError(`${where}.url must be https`);
  const method = o.method as SourceMethod;
  if (!METHODS.includes(method)) throw new RegistryError(`${where}.method must be one of ${METHODS.join(', ')}`);
  if (typeof o.enabled !== 'boolean') throw new RegistryError(`${where}.enabled must be true or false`);
  const poll = o.poll_minutes;
  let pollMinutes: number | null = null;
  if (method === 'shopify_json') {
    if (typeof poll !== 'number' || !Number.isFinite(poll)) throw new RegistryError(`${where}.poll_minutes is required for shopify_json`);
    pollMinutes = Math.max(MIN_POLL_MINUTES, poll);
  }
  return {
    id,
    name: str('name'),
    url: url.replace(/\/+$/, ''),
    tier: typeof o.tier === 'number' ? o.tier : 3,
    type: typeof o.type === 'string' ? o.type : 'other',
    artists: Array.isArray(o.artists) ? o.artists.filter((a): a is string => typeof a === 'string') : [],
    method,
    platformVerified: o.platform_verified === true,
    pollMinutes,
    // Only shopify_json sources can be "enabled": the others are never fetched.
    enabled: method === 'shopify_json' && o.enabled === true,
    notes: typeof o.notes === 'string' ? o.notes : '',
  };
}

export function parseSourceRegistry(raw: unknown): DropSource[] {
  const list = (raw as { sources?: unknown } | null)?.sources;
  if (!Array.isArray(list)) throw new RegistryError('expected { "sources": [...] }');
  const out = list.map(parseOne);
  const seen = new Set<string>();
  for (const s of out) {
    if (seen.has(s.id)) throw new RegistryError(`duplicate id ${s.id}`);
    seen.add(s.id);
  }
  return out;
}

/** "www.target.com" and "target.com" are the same store. */
export const bareHost = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, '');

/**
 * The registry entry that says this host must never be fetched
 * (announcement_only), if any. Used to refuse store-page imports from it.
 */
export function noFetchSourceFor(url: string, sources: readonly DropSource[]): DropSource | null {
  let host: string;
  try {
    host = bareHost(url);
  } catch {
    return null;
  }
  return sources.find((s) => s.method === 'announcement_only' && (host === bareHost(s.url) || host.endsWith(`.${bareHost(s.url)}`))) ?? null;
}

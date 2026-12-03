/**
 * Discogs adapter. https://www.discogs.com/developers
 *
 * Requires a personal access token: as of late 2026 the API answers 401 to
 * unauthenticated requests on every endpoint we use (verified against
 * /releases, /masters and /marketplace/stats). Price suggestions additionally
 * need seller settings filled in on Discogs.
 *
 * The public API does not expose individual sold listings, so evidence here is
 * price suggestions (derived from Discogs sales history) and current asking
 * prices. The model weights them accordingly.
 */

import type { Comparable, ComparableSale, DiscogsMatch, MarketDepth, Release } from '../src/types';
import type { DiscogsApi } from './marketplace/discogs/api';
import { parsePressingSize } from './storeParse';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// --- Raw response shapes (only the fields we read) ----------------------------

interface RawArtist { name: string }
interface RawFormat { name: string; qty?: string; descriptions?: string[]; text?: string }
interface RawRelease {
  id: number;
  title: string;
  artists?: RawArtist[];
  labels?: { name: string }[];
  formats?: RawFormat[];
  year?: number;
  released?: string;
  master_id?: number;
  lowest_price?: number | null;
  num_for_sale?: number;
  community?: { have?: number; want?: number };
  notes?: string;
}
interface RawMaster { id: number; title: string; artists?: RawArtist[]; year?: number; main_release?: number }
interface RawVersion {
  id: number;
  title: string;
  format?: string;
  label?: string;
  released?: string;
  major_formats?: string[];
}
interface RawSearchResult {
  id: number;
  type: 'master' | 'release';
  master_id?: number;
  title: string;
  year?: string;
  format?: string[];
  label?: string[];
  thumb?: string;
}
type RawSuggestions = Record<string, { value: number; currency: string }>;

// --- Helpers -------------------------------------------------------------------

/** Discogs appends " (2)" etc. to disambiguate artist names. */
export const cleanArtist = (name: string) => name.replace(/\s*\(\d+\)$/, '').replace(/\*$/, '').trim();

const COLOUR = /\b(colou?r(ed)?|red|blue|green|yellow|orange|purple|pink|white|clear|transparent|translucent|splatter|marble|swirl|galaxy|smoke|glow|picture disc|zoetrope|opaque|cream|bone|gold|silver|tortoise|sea ?glass)\b/i;
const LIMITED = /\b(limited edition|numbered|ltd|exclusive)\b/i;

export function describeFormats(formats: RawFormat[] | undefined): string {
  return (formats ?? [])
    .map((f) => [f.text, ...(f.descriptions ?? [])].filter(Boolean).join(', '))
    .filter(Boolean)
    .join('; ');
}

/** Parse discogs.com/master/123-foo or /release/456 into an id. */
export function parseDiscogsUrl(url: string): { type: 'master' | 'release'; id: number } | null {
  const m = /discogs\.com\/(?:[a-z]{2}\/)?(master|release)s?\/(\d+)/i.exec(url);
  return m ? { type: m[1]!.toLowerCase() as 'master' | 'release', id: Number(m[2]) } : null;
}

export function toRelease(r: RawRelease): Release {
  const formats = describeFormats(r.formats);
  return {
    artist: cleanArtist(r.artists?.map((a) => cleanArtist(a.name)).join(' & ') ?? ''),
    title: r.title,
    label: r.labels?.[0]?.name ?? '',
    variant: formats,
    pressingSize: parsePressingSize(`${formats}. ${r.notes ?? ''}`),
    releaseDate: r.released && /^\d{4}/.test(r.released) ? r.released.replace(/-00/g, '-01') : `${r.year ?? 1970}-01-01`,
    discogsReleaseId: r.id,
    discogsMasterId: r.master_id ?? null,
  };
}

/**
 * How alike a past version is to the drop, 0-1. Same album is the baseline;
 * colour/limited editions compare better with colour/limited editions, and
 * recent pressings better than old ones.
 */
export function versionSimilarity(dropVariant: string, versionFormat: string, versionYear: number | null, dropYear: number): number {
  let s = 0.6;
  const dropSpecial = COLOUR.test(dropVariant) || LIMITED.test(dropVariant);
  const verSpecial = COLOUR.test(versionFormat) || LIMITED.test(versionFormat);
  if (dropSpecial && verSpecial) s += 0.15;
  else if (dropSpecial !== verSpecial) s -= 0.15;
  if (versionYear !== null) {
    const gap = Math.abs(dropYear - versionYear);
    if (gap <= 3) s += 0.1;
    else if (gap > 15) s -= 0.15;
  }
  return Math.round(Math.max(0.3, Math.min(0.95, s)) * 100) / 100;
}

// --- Client --------------------------------------------------------------------

export class DiscogsAuthError extends Error {
  constructor() {
    super('Discogs requires a personal access token for all API access. Add DISCOGS_TOKEN to .env and restart.');
    this.name = 'DiscogsAuthError';
  }
}

/**
 * Catalogue reads for scoring drops. Shares the server's one DiscogsApi (and
 * so its rate-limit queue, User-Agent and cache) with the listings adapter.
 */
export class DiscogsClient {
  constructor(private readonly api: DiscogsApi) {}

  get authenticated() {
    return this.api.authenticated;
  }

  private get<T>(path: string, ttlMs: number): Promise<T> {
    if (!this.authenticated) return Promise.reject(new DiscogsAuthError());
    return this.api.get<T>(path, ttlMs);
  }

  getRelease(id: number) {
    return this.get<RawRelease>(`/releases/${id}?curr_abbr=USD`, 3 * DAY);
  }
  getMaster(id: number) {
    return this.get<RawMaster>(`/masters/${id}`, 7 * DAY);
  }
  async getMasterVersions(id: number): Promise<RawVersion[]> {
    const r = await this.get<{ versions: RawVersion[] }>(`/masters/${id}/versions?per_page=100&sort=released&sort_order=desc`, DAY);
    return r.versions ?? [];
  }
  /** Needs a token and seller settings; returns null when unavailable. */
  async getPriceSuggestions(releaseId: number): Promise<RawSuggestions | null> {
    if (!this.authenticated) return null;
    try {
      const r = await this.get<RawSuggestions>(`/marketplace/price_suggestions/${releaseId}`, DAY);
      return Object.keys(r).length ? r : null;
    } catch {
      return null;
    }
  }

  async search(q: string, type: 'master' | 'release' = 'master'): Promise<DiscogsMatch[]> {
    const r = await this.get<{ results: RawSearchResult[] }>(
      `/database/search?q=${encodeURIComponent(q)}&type=${type}&format=Vinyl&per_page=12`,
      DAY,
    );
    return (r.results ?? []).map((x) => ({
      type: x.type,
      id: x.id,
      masterId: x.type === 'master' ? x.id : (x.master_id || null),
      title: x.title,
      year: x.year ?? null,
      format: x.format?.join(', ') ?? null,
      label: x.label?.[0] ?? null,
      thumb: x.thumb || null,
    }));
  }

  /**
   * Turn a pasted Discogs URL into a match. Without a token the ids are taken
   * from the URL alone (unverified), so a drop can be linked now and scored
   * once a token is added.
   */
  async resolveUrl(url: string): Promise<DiscogsMatch> {
    const parsed = parseDiscogsUrl(url);
    if (!parsed) throw new Error('Not a Discogs master or release URL.');
    if (!this.authenticated) {
      return {
        type: parsed.type, id: parsed.id, masterId: parsed.type === 'master' ? parsed.id : null,
        title: `${parsed.type} ${parsed.id} (not verified: no Discogs token)`, year: null, format: null, label: null, thumb: null,
      };
    }
    if (parsed.type === 'master') {
      const m = await this.getMaster(parsed.id);
      return {
        type: 'master', id: m.id, masterId: m.id,
        title: `${m.artists?.map((a) => cleanArtist(a.name)).join(' & ') ?? ''} - ${m.title}`,
        year: m.year ? String(m.year) : null, format: null, label: null, thumb: null,
      };
    }
    const r = await this.getRelease(parsed.id);
    const rel = toRelease(r);
    return {
      type: 'release', id: r.id, masterId: r.master_id ?? null, title: `${rel.artist} - ${rel.title}`,
      year: r.year ? String(r.year) : null, format: rel.variant || null, label: rel.label || null, thumb: null,
    };
  }

  async marketDepth(releaseId: number): Promise<MarketDepth> {
    const r = await this.getRelease(releaseId);
    return {
      numForSale: r.num_for_sale ?? null,
      lowestPrice: r.lowest_price ?? null,
      have: r.community?.have ?? null,
      want: r.community?.want ?? null,
    };
  }

  /** Price evidence for one pressing: suggestion (sales-derived) + lowest ask. */
  async priceEvidence(releaseId: number, today: string): Promise<{ sales: ComparableSale[]; market: MarketDepth; release: Release }> {
    const r = await this.getRelease(releaseId);
    const sales: ComparableSale[] = [];
    const sugg = await this.getPriceSuggestions(releaseId);
    const nm = sugg?.['Near Mint (NM or M-)'] ?? sugg?.['Mint (M)'];
    if (nm && nm.value > 0) {
      sales.push({ date: today, price: Math.round(nm.value * 100) / 100, platform: 'discogs', kind: 'suggested', condition: 'Near Mint (NM or M-)' });
    }
    if (r.lowest_price && r.lowest_price > 0) {
      sales.push({ date: today, price: r.lowest_price, platform: 'discogs', kind: 'asking', condition: 'lowest listing' });
    }
    return {
      sales,
      release: toRelease(r),
      market: { numForSale: r.num_for_sale ?? null, lowestPrice: r.lowest_price ?? null, have: r.community?.have ?? null, want: r.community?.want ?? null },
    };
  }

  /** Other vinyl pressings of the same album, as comparables. */
  async comparables(opts: { masterId: number; excludeReleaseId: number | null; dropVariant: string; dropYear: number; max?: number }): Promise<Comparable[]> {
    const today = new Date().toISOString().slice(0, 10);
    const versions = (await this.getMasterVersions(opts.masterId)).filter(
      (v) => v.id !== opts.excludeReleaseId && ((v.major_formats ?? []).includes('Vinyl') || /vinyl|LP/i.test(v.format ?? '')),
    );
    const ranked = versions
      .map((v) => {
        const year = v.released ? Number.parseInt(v.released.slice(0, 4), 10) : Number.NaN;
        return { v, sim: versionSimilarity(opts.dropVariant, v.format ?? '', Number.isFinite(year) ? year : null, opts.dropYear) };
      })
      .sort((a, b) => b.sim - a.sim)
      .slice(0, opts.max ?? 6);

    const comps: Comparable[] = [];
    for (const { v, sim } of ranked) {
      const ev = await this.priceEvidence(v.id, today);
      comps.push({
        release: ev.release,
        retailPrice: null,
        similarity: sim,
        sales: ev.sales,
        market: ev.market,
        url: `https://www.discogs.com/release/${v.id}`,
      });
    }
    return comps;
  }
}

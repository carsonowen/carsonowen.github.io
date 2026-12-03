import { describe, expect, it } from 'vitest';
import { localRegistryJson } from './localRegistry';
import { MIN_POLL_MINUTES, RegistryError, noFetchSourceFor, parseSourceRegistry } from './sources';

// drop_sources.json is private (not in the public repo): these run only where it exists.
const sources = localRegistryJson ? parseSourceRegistry(localRegistryJson) : [];

describe.skipIf(!localRegistryJson)('drop_sources.json', () => {
  it('parses every entry', () => {
    expect(sources).toHaveLength(25);
    expect(new Set(sources.map((s) => s.method))).toEqual(new Set(['shopify_json', 'announcement_only', 'manual']));
  });

  it('ships with every source disabled', () => {
    expect(sources.filter((s) => s.enabled)).toEqual([]);
  });

  it('gives every polled source a floor of at least MIN_POLL_MINUTES', () => {
    for (const s of sources.filter((x) => x.method === 'shopify_json')) expect(s.pollMinutes).toBeGreaterThanOrEqual(MIN_POLL_MINUTES);
    for (const s of sources.filter((x) => x.method !== 'shopify_json')) expect(s.pollMinutes).toBeNull();
  });
});

describe('registry validation', () => {
  const entry = { id: 'x', name: 'X', url: 'https://x.example', method: 'shopify_json', poll_minutes: 30, enabled: false };

  it('never lets an announcement_only or manual source be enabled', () => {
    const [s] = parseSourceRegistry({ sources: [{ ...entry, method: 'announcement_only', poll_minutes: null, enabled: true }] });
    expect(s!.enabled).toBe(false);
  });

  it('raises a too-short poll interval to the floor', () => {
    expect(parseSourceRegistry({ sources: [{ ...entry, poll_minutes: 1 }] })[0]!.pollMinutes).toBe(MIN_POLL_MINUTES);
  });

  it('rejects malformed entries', () => {
    expect(() => parseSourceRegistry({ sources: [entry, entry] })).toThrow(/duplicate id/);
    expect(() => parseSourceRegistry({ sources: [{ ...entry, url: 'http://x.example' }] })).toThrow(/https/);
    expect(() => parseSourceRegistry({ sources: [{ ...entry, poll_minutes: null }] })).toThrow(/poll_minutes/);
    expect(() => parseSourceRegistry({ sources: [{ ...entry, method: 'scrape_html' }] })).toThrow(RegistryError);
    expect(() => parseSourceRegistry({})).toThrow(RegistryError);
  });
});

describe.skipIf(!localRegistryJson)('no-fetch hosts', () => {
  it('matches announcement-only stores by host, with or without www', () => {
    expect(noFetchSourceFor('https://www.target.com/p/some-vinyl/-/A-1', sources)?.id).toBe('target');
    expect(noFetchSourceFor('https://target.com/p/x', sources)?.id).toBe('target');
    expect(noFetchSourceFor('https://www.urbanoutfitters.com/shop/x', sources)?.id).toBe('urban-outfitters');
  });

  it('does not match look-alikes or polled stores', () => {
    expect(noFetchSourceFor('https://target.com.evil.example/x', sources)).toBeNull();
    expect(noFetchSourceFor('https://www.islandrecords.com/products/x', sources)).toBeNull();
    expect(noFetchSourceFor('not a url', sources)).toBeNull();
  });
});

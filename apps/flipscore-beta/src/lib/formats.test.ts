import { describe, expect, it } from 'vitest';
import { mediaKind } from './formats';

describe('mediaKind', () => {
  it.each([
    // Format strings as they come back from a real Discogs inventory.
    ['LP, Album, RP, Whi', 'vinyl'],
    ['2xLP, Mixtape, RE, Pur', 'vinyl'],
    ['LP + LP, Album', 'vinyl'],
    ['8", Single', 'vinyl'],
    ['7", Single, Ltd', 'vinyl'],
    ['CD, Album, Club', 'cd'],
    ['2xCD, Comp', 'cd'],
    ['5xCD, Comp', 'cd'],
    ['HDCD, Album, M/Print, Son', 'cd'],
    ['Cass, Album, Club, RCA', 'tape'],
    ['8-Trk, Album', 'tape'],
    // eBay-style words.
    ['Vinyl', 'vinyl'],
    ['Cassette', 'tape'],
    // Anything else.
    ['DVD, Album', 'other'],
    ['Box Set', 'other'],
    ['', 'other'],
  ] as const)('%s -> %s', (format, kind) => {
    expect(mediaKind(format)).toBe(kind);
  });

  it('copes with a missing format', () => {
    expect(mediaKind(null)).toBe('other');
    expect(mediaKind(undefined)).toBe('other');
  });
});

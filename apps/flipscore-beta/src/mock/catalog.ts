/**
 * ALL DATA IN THIS FILE IS FABRICATED.
 *
 * Artists, albums, labels, variants and stores are invented for the prototype.
 * Any resemblance to real artists or releases is coincidental. Store URLs use
 * the reserved example.com domain and are never fetched.
 */

export type Genre = 'indie' | 'rock' | 'jazz';

export interface MockArtist {
  name: string;
  genre: Genre;
  /** 0-1: how much collector demand this artist carries. */
  popularity: number;
  albums: string[];
}

export const ARTISTS: MockArtist[] = [
  { name: 'The Pale Orchards', genre: 'indie', popularity: 0.85, albums: ['Winter Arcade', 'Small Hours', 'Lantern Season'] },
  { name: 'Juniper Static', genre: 'indie', popularity: 0.7, albums: ['Signal Fade', 'Paper Satellites'] },
  { name: 'Holloway Youth', genre: 'indie', popularity: 0.55, albums: ['Basement Hymnal', 'Everything Was Loud'] },
  { name: 'Saint Marrow', genre: 'indie', popularity: 0.75, albums: ['Bone Orchard', 'The Quiet Fire', 'Halfmoon Motel'] },
  { name: 'Glass Antlers', genre: 'indie', popularity: 0.4, albums: ['Northern Lull', 'Deer in Static'] },
  { name: 'Wren & the Tidelines', genre: 'indie', popularity: 0.6, albums: ['Saltwater Letters', 'Undertow'] },
  { name: 'Moth Parade', genre: 'indie', popularity: 0.3, albums: ['Porchlight', 'Cheap Wings'] },
  { name: 'Cassette Weather', genre: 'indie', popularity: 0.5, albums: ['Rewind Forecast', 'Tape Hiss Summer'] },
  { name: 'Little Kestrel', genre: 'indie', popularity: 0.45, albums: ['Hover', 'Field Recordings'] },
  { name: 'Ironwood Kings', genre: 'rock', popularity: 0.65, albums: ['Rust & Thunder', 'Blackwater Revival'] },
  { name: 'Rust Belt Choir', genre: 'rock', popularity: 0.5, albums: ['Steel Town Psalms', 'Overtime'] },
  { name: 'Halcyon Wreck', genre: 'rock', popularity: 0.8, albums: ['Static Bloom', 'Kerosene Dreams', 'Live at the Grange'] },
  { name: 'Black Lantern Society', genre: 'rock', popularity: 0.35, albums: ['Gaslight', 'Seance Tapes'] },
  { name: 'The Sundowners Club', genre: 'rock', popularity: 0.25, albums: ['Last Call', 'Neon Prairie'] },
  { name: 'Dovetail Grey', genre: 'rock', popularity: 0.55, albums: ['Carpentry', 'Joinery'] },
  { name: 'Marlowe Vance Quartet', genre: 'jazz', popularity: 0.6, albums: ['Blue Meridian', 'Late Set at the Kestrel'] },
  { name: 'Odessa Kline Trio', genre: 'jazz', popularity: 0.7, albums: ['Night Ferry', 'Slow Bloom'] },
  { name: 'Theo Achterberg Ensemble', genre: 'jazz', popularity: 0.35, albums: ['Polder Suite', 'Canal Light'] },
  { name: 'Ruth Calloway', genre: 'jazz', popularity: 0.5, albums: ['Velvet Ledger', 'Sunday Standards'] },
  { name: 'The Nightjar Sextet', genre: 'jazz', popularity: 0.45, albums: ['Dusk Variations', 'Moorland'] },
  { name: 'Ilse Okafor', genre: 'jazz', popularity: 0.65, albums: ['Tidewater', 'Harmattan'] },
];

export const LABELS: Record<Genre, string[]> = {
  indie: ['Thistle Records', 'Low Orbit Sound', 'Parlour Tapes', 'Saltmarsh Music'],
  rock: ['Copperline', 'Northbound Wax', 'Kiln Records'],
  jazz: ['Blue Hour Recordings', 'Meridian Jazz Archive', 'Kiln Records'],
};

/** Variant name plus how much collectors tend to want it (log-scale bump). */
export const VARIANTS: { name: string; appeal: number }[] = [
  { name: 'clear w/ black splatter', appeal: 0.1 },
  { name: 'translucent red', appeal: 0.05 },
  { name: 'sea glass', appeal: 0.15 },
  { name: 'coke bottle clear', appeal: 0.05 },
  { name: 'cream & oxblood galaxy', appeal: 0.2 },
  { name: 'black ice', appeal: 0.0 },
  { name: 'orange crush', appeal: 0.05 },
  { name: 'half-and-half bone/black', appeal: 0.1 },
  { name: 'glow in the dark', appeal: 0.25 },
  { name: '180g black, numbered', appeal: -0.05 },
  { name: 'tri-color stripe', appeal: 0.2 },
  { name: 'milky clear w/ gold flake', appeal: 0.15 },
  { name: 'evergreen marble', appeal: 0.1 },
  { name: 'tan & white quad', appeal: 0.15 },
  { name: 'cloudy purple', appeal: 0.05 },
  { name: 'smoke', appeal: 0.0 },
  { name: 'highlighter yellow', appeal: 0.05 },
  { name: 'opaque baby blue (indie exclusive)', appeal: 0.2 },
  { name: 'zoetrope picture disc', appeal: 0.3 },
  { name: 'deep sea blue (club edition)', appeal: 0.25 },
  { name: 'tortoiseshell', appeal: 0.1 },
  { name: 'ghostly white', appeal: 0.05 },
];

export const PRESSING_SIZES = [300, 500, 500, 750, 1000, 1000, 1500, 2000, 3000];

export const STORES: { name: string; slug: string }[] = [
  { name: 'Needle & Groove', slug: 'needle-and-groove' },
  { name: 'Wax Hollow', slug: 'wax-hollow' },
  { name: 'Spinward Records', slug: 'spinward' },
  { name: 'Crate District', slug: 'crate-district' },
  { name: 'Lowtide Vinyl Co.', slug: 'lowtide' },
  { name: 'Rough Cut Club', slug: 'rough-cut-club' },
  { name: 'Label webstore', slug: 'label-store' },
];

export const RETAIL_PRICES: Record<Genre, number[]> = {
  indie: [24.98, 27.98, 29.98, 31.98, 34.98, 36.98],
  rock: [26.98, 29.98, 32.98, 35.98, 39.98],
  jazz: [29.98, 34.98, 39.98, 44.98, 54.98],
};

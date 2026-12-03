/**
 * What kind of physical media a listing is, from its format text.
 *
 * Marketplaces describe formats as free text: Discogs gives "2xLP, Album, RE",
 * "CD, Comp", "Cass, Album", '8"'; eBay uses words like "Vinyl" or "Cassette".
 * The first format named decides (an "LP + CD" set counts as vinyl).
 */

export type MediaKind = 'vinyl' | 'cd' | 'tape' | 'other';

export const MEDIA_KINDS: readonly MediaKind[] = ['vinyl', 'cd', 'tape', 'other'];

export const MEDIA_KIND_LABEL: Record<MediaKind, string> = { vinyl: 'Vinyl', cd: 'CD', tape: 'Cassette', other: 'Other' };

const VINYL = /^(lp|ep|vinyl|flexi(-disc)?|lathe( cut)?|acetate|shellac|\d+(\.\d+)?"|\d+ ?(in|inch))$/;
const CD = /^(cd|hdcd|sacd|cdr|cdv|cd-r|shm-cd|blu-spec cd|minidisc cd|compact disc)$/;
const TAPE = /^(cass|cassette|tape|8-trk|8-track|4-trk|dat|dcc|microcassette|reel(-to-reel)?)$/;

export function mediaKind(format: string | null | undefined): MediaKind {
  // The first format named: "2xLP, Album" -> "2xLP"; "LP + CD" -> "LP".
  const first = (format ?? '').split(/[,+]/)[0]!.trim().toLowerCase();
  const name = first.replace(/^\d+\s*x\s*/, ''); // "2xLP" -> "LP", "5xCD" -> "CD"
  if (VINYL.test(name)) return 'vinyl';
  if (CD.test(name)) return 'cd';
  if (TAPE.test(name)) return 'tape';
  return 'other';
}

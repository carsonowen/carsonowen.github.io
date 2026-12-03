/**
 * Record grading, marketplace-agnostic. Goldmine grades are shared by Discogs
 * and eBay's record categories; each adapter maps them to its own wording.
 */

import type { ListingStatus, ListingValues, MediaGrade, SleeveGrade } from '../types';

/** Best to worst. */
export const MEDIA_GRADES: readonly MediaGrade[] = ['M', 'NM', 'VG+', 'VG', 'G+', 'G', 'F', 'P'];
export const SLEEVE_GRADES: readonly SleeveGrade[] = [...MEDIA_GRADES, 'generic', 'not-graded', 'no-cover'];

export const GRADE_LABEL: Record<SleeveGrade, string> = {
  M: 'M', NM: 'NM or M-', 'VG+': 'VG+', VG: 'VG', 'G+': 'G+', G: 'G', F: 'F', P: 'P',
  generic: 'Generic', 'not-graded': 'Not Graded', 'no-cover': 'No Cover',
};

export const isMediaGrade = (v: unknown): v is MediaGrade => typeof v === 'string' && (MEDIA_GRADES as readonly string[]).includes(v);
export const isSleeveGrade = (v: unknown): v is SleeveGrade => typeof v === 'string' && (SLEEVE_GRADES as readonly string[]).includes(v);

/** 0 = Mint. Lower is better. */
export const gradeRank = (g: MediaGrade) => MEDIA_GRADES.indexOf(g);

/**
 * Statuses a listing can be edited from. Discogs: For Sale, Draft or Expired;
 * a Sold listing can't be edited, only relisted as a new listing.
 */
export const EDITABLE_STATUSES: readonly ListingStatus[] = ['for-sale', 'draft', 'expired'];

export function editRefusal(status: ListingStatus, statusLabel: string): string | null {
  if (EDITABLE_STATUSES.includes(status)) return null;
  if (status === 'sold') return `This listing is ${statusLabel}. Sold listings can't be edited; create a new listing for another copy instead.`;
  return `This listing is ${statusLabel}. Only For Sale, Draft or Expired listings can be edited.`;
}

/** Everything wrong with a set of listing values, before anything is sent. [] = OK. */
export function listingValueProblems(v: Partial<ListingValues>): string[] {
  const out: string[] = [];
  if (!isMediaGrade(v.condition)) out.push(`media condition must be one of ${MEDIA_GRADES.join(', ')} (got ${String(v.condition)})`);
  if (v.sleeveCondition !== null && v.sleeveCondition !== undefined && !isSleeveGrade(v.sleeveCondition)) {
    out.push(`sleeve condition must be one of ${SLEEVE_GRADES.map((g) => GRADE_LABEL[g]).join(', ')} (got ${String(v.sleeveCondition)})`);
  }
  if (typeof v.price !== 'number' || !Number.isFinite(v.price) || v.price <= 0 || v.price > 100_000) out.push('price must be a positive amount');
  else if (Math.round(v.price * 100) !== Number((v.price * 100).toFixed(6))) out.push('price can have at most two decimals');
  if (typeof v.currency !== 'string' || !/^[A-Z]{3}$/.test(v.currency)) out.push('currency must be a 3-letter code');
  if (typeof v.comments === 'string' && v.comments.length > 2000) out.push('comments are too long');
  return out;
}

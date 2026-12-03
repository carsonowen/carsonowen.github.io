/**
 * The web version's settings (Discogs token, username, write switch), kept in
 * this browser's localStorage. Never sent anywhere except the token to Discogs,
 * on Discogs API calls. Not part of a backup file.
 */

import type { WebSettings } from '../../server/browser/protocol';

const KEY = 'flipscore.web.settings';

export const EMPTY_SETTINGS: WebSettings = { discogsToken: null, discogsUsername: null, writesEnabled: false, staleDays: null };

export function loadSettings(): WebSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return EMPTY_SETTINGS;
    const v = JSON.parse(raw) as Partial<WebSettings>;
    return {
      discogsToken: typeof v.discogsToken === 'string' && v.discogsToken.trim() ? v.discogsToken.trim() : null,
      discogsUsername: typeof v.discogsUsername === 'string' && v.discogsUsername.trim() ? v.discogsUsername.trim() : null,
      writesEnabled: v.writesEnabled === true,
      staleDays: typeof v.staleDays === 'number' && v.staleDays > 0 ? Math.round(v.staleDays) : null,
    };
  } catch {
    return EMPTY_SETTINGS;
  }
}

/** Returns false if the browser won't store it (private window, blocked storage). */
export function saveSettings(s: WebSettings): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

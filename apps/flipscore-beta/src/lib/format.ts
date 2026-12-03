/** Display formatting. Money always shows exactly two decimals. */

const usdFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0Fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** $1,234.50 · signed: +$12.00 / −$3.10 (true minus sign, so columns align). */
export function usd(x: number, opts: { signed?: boolean; whole?: boolean } = {}): string {
  const body = (opts.whole ? usd0Fmt : usdFmt).format(Math.abs(x));
  if (x < 0) return `−$${body}`;
  return `${opts.signed && x > 0 ? '+' : ''}$${body}`;
}

export const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;

export const intFmt = (n: number) => n.toLocaleString('en-US');

const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const shortDateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dateTimeFmt = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
});

export const fmtDate = (iso: string) => dateFmt.format(new Date(iso));
export const fmtShortDate = (iso: string) => shortDateFmt.format(new Date(iso));
export const fmtDateTime = (iso: string) => dateTimeFmt.format(new Date(iso));
/** 2025-03-11, for dense tables. */
export const isoDay = (iso: string) => iso.slice(0, 10);

/** "in 3d 4h", "2h ago", "in 45m". */
export function relTime(targetIso: string, now: Date): string {
  const diff = Date.parse(targetIso) - now.getTime();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  const body = d >= 1 ? `${d}d ${h % 24}h` : h >= 1 ? `${h}h ${m % 60}m` : `${m}m`;
  return diff >= 0 ? `in ${body}` : `${body} ago`;
}

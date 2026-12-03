import { useMemo, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import type { Confidence, DropStatus, LotStatus, Platform, PurchaseLimit, PurchaseLimitScope } from '../types';
import { pct, usd } from '../lib/format';

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** Monospace, right-aligned money. `tone` colours by sign (sign is always printed when signed). */
export function Money({ value, signed, tone, whole, className = '' }: {
  value: number;
  signed?: boolean;
  tone?: boolean;
  whole?: boolean;
  className?: string;
}) {
  const color = tone ? (value > 0 ? 'text-pos' : value < 0 ? 'text-neg' : 'text-ink-2') : '';
  return <span className={`num ${color} ${className}`}>{usd(value, { signed, whole })}</span>;
}

/**
 * The ONLY way to render a predicted price. `confidence` is required: a
 * prediction never appears as a single number or without its confidence.
 */
export function PredictedRange({ low, high, confidence, signed, tone, showConfidence = true }: {
  low: number;
  high: number;
  confidence: Confidence;
  signed?: boolean;
  tone?: boolean;
  /** Set false only when ConfidenceDots for the same prediction sit in the same row. */
  showConfidence?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span className="num">
        <Money value={low} signed={signed} tone={tone} />
        <span className="text-muted px-1">…</span>
        <Money value={high} signed={signed} tone={tone} />
      </span>
      {showConfidence && <ConfidenceDots level={confidence} />}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Visual scales
// ---------------------------------------------------------------------------

const CONF_LEVEL: Record<Confidence, number> = { low: 1, medium: 2, high: 3 };

export function ConfidenceDots({ level, withLabel }: { level: Confidence; withLabel?: boolean }) {
  const n = CONF_LEVEL[level];
  return (
    <span className="inline-flex items-center gap-1.5" title={`${level} confidence`}>
      <span className="inline-flex gap-[3px]" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span
            key={i}
            className={`h-[7px] w-[7px] rounded-full border ${i <= n ? 'bg-ink border-ink' : 'border-line-strong'}`}
          />
        ))}
      </span>
      <span className={withLabel ? 'text-ink-2 text-xs' : 'sr-only'}>{level} confidence</span>
    </span>
  );
}

/** Probability of profit: bar with a 50% tick, plus the figure. */
export function ProbBar({ p, width = 72 }: { p: number; width?: number }) {
  const fill = p >= 0.5 ? 'var(--pos)' : 'var(--neg)';
  return (
    <span className="inline-flex items-center gap-2" title={`${pct(p)} probability of profit`}>
      <svg width={width} height={10} role="img" aria-label={`${pct(p)} probability of profit`} className="shrink-0">
        <rect x={0} y={2} width={width} height={6} rx={1.5} fill="var(--mid)" />
        <rect x={0} y={2} width={Math.max(2, p * width)} height={6} rx={1.5} fill={fill} />
        <line x1={width / 2} x2={width / 2} y1={0} y2={10} stroke="var(--text-2)" strokeWidth={1} />
      </svg>
      <span className="num w-9 text-ink-2">{pct(p)}</span>
    </span>
  );
}

/**
 * Net P/L range strip: where [low, high] sits relative to zero. `domain` is
 * the symmetric half-width so every row in a table shares one scale.
 */
export function RangeStrip({ low, high, domain, width = 96 }: { low: number; high: number; domain: number; width?: number }) {
  const x = (v: number) => ((Math.max(-domain, Math.min(domain, v)) + domain) / (2 * domain)) * width;
  const zero = x(0);
  const lo = x(low);
  const hi = x(high);
  return (
    <svg width={width} height={12} aria-hidden className="shrink-0">
      <rect x={0} y={5} width={width} height={2} fill="var(--mid)" />
      {lo < zero && <rect x={lo} y={2} width={Math.max(1.5, Math.min(hi, zero) - lo)} height={8} rx={1.5} fill="var(--neg)" />}
      {hi > zero && <rect x={Math.max(lo, zero)} y={2} width={Math.max(1.5, hi - Math.max(lo, zero))} height={8} rx={1.5} fill="var(--pos)" />}
      <line x1={zero} x2={zero} y1={0} y2={12} stroke="var(--text)" strokeWidth={1} />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------

export function DropStatusBadge({ status }: { status: DropStatus }) {
  if (status === 'live') {
    return (
      <span className="inline-flex items-center gap-1.5 text-live font-semibold text-[11px] tracking-wide">
        <span className="h-1.5 w-1.5 rounded-full bg-live animate-pulse" aria-hidden />
        LIVE
      </span>
    );
  }
  if (status === 'upcoming') return <span className="text-ink-2 text-[11px] tracking-wide">UPCOMING</span>;
  return <span className="text-muted text-[11px] tracking-wide line-through decoration-muted/60">SOLD OUT</span>;
}

export function LotStatusBadge({ status }: { status: LotStatus }) {
  const cls = status === 'sold' ? 'text-muted' : status === 'listed' || status === 'partial' ? 'text-ink' : 'text-ink-2';
  return <span className={`text-[11px] tracking-wide uppercase ${cls}`}>{status === 'partial' ? 'part sold' : status}</span>;
}

const SCOPE_SHORT: Record<PurchaseLimitScope, string> = { order: 'order', customer: 'customer', household: 'household', account: 'account' };
const SCOPE_ABBR: Record<PurchaseLimitScope, string> = { order: 'order', customer: 'cust', household: 'house', account: 'acct' };

/** "≤2 / customer". Shows "limit ?" when none was found, which is not "no limit". */
export function PurchaseLimitBadge({ limit, compact }: { limit: PurchaseLimit | null; compact?: boolean }) {
  if (!limit) {
    return (
      <span className="text-[11px] text-muted" title="No purchase limit found. Check the store page.">
        limit ?
      </span>
    );
  }
  const title = `Max ${limit.max} per ${limit.scope}${limit.source === 'parsed' ? ` (read from the store page: "${limit.evidence ?? ''}")` : ' (entered manually)'}`;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px]" title={title}>
      <span className="num rounded-sm border border-line-strong px-1 text-ink">≤{limit.max}</span>
      <span className="text-ink-2">/{compact ? SCOPE_ABBR[limit.scope] : SCOPE_SHORT[limit.scope]}</span>
    </span>
  );
}

export const PLATFORM_LABEL: Record<Platform, string> = { discogs: 'Discogs', ebay: 'eBay' };

export function PlatformTag({ platform }: { platform: Platform }) {
  return (
    <span className="inline-block rounded-sm border border-line px-1 text-[10px] uppercase tracking-wide text-ink-2">
      {platform === 'discogs' ? 'DCG' : 'EBAY'}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Layout bits
// ---------------------------------------------------------------------------

export function Panel({ title, right, children, className = '' }: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-md border border-line bg-panel ${className}`}>
      {(title || right) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-3 py-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">{title}</h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-md border border-line bg-panel px-3 py-2">
      <div className="text-[11px] uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-0.5 text-lg leading-tight">{children}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-sm border px-2 py-0.5 text-xs transition-colors ${
        active ? 'border-ink-2 bg-panel-2 text-ink' : 'border-line text-muted hover:text-ink-2'
      }`}
    >
      {children}
    </button>
  );
}

export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="mr-0.5 text-[11px] uppercase tracking-wider text-muted">{label}</span>
      {children}
    </div>
  );
}

export function Loading() {
  return <div className="p-6 text-muted">Loading…</div>;
}

export function ErrorBox({ error }: { error: Error }) {
  return <div className="m-4 rounded-md border border-neg p-4 text-neg">Failed to load: {error.message}</div>;
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

export type SortDir = 'asc' | 'desc';
export interface SortState<K extends string> {
  key: K;
  dir: SortDir;
}

export function useSort<T, K extends string>(
  rows: readonly T[],
  accessors: Record<K, (row: T) => number | string>,
  initial: SortState<NoInfer<K>>,
) {
  const [sort, setSort] = useState<SortState<K>>(initial);
  const sorted = useMemo(() => {
    const get = accessors[sort.key];
    const mul = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * mul;
    });
    // accessors are defined inline by callers; key + dir + rows determine the result
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort]);
  const toggle = (key: K, defaultDir: SortDir = 'desc') =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: defaultDir }));
  return { sorted, sort, toggle };
}

export function SortTh<K extends string>({ k, sort, onSort, children, align = 'left', defaultDir = 'desc', className = '' }: {
  k: K;
  sort: SortState<K>;
  onSort: (k: K, defaultDir?: SortDir) => void;
  children: ReactNode;
  align?: 'left' | 'right';
  defaultDir?: SortDir;
  className?: string;
}) {
  const active = sort.key === k;
  return (
    <th
      className={`${align === 'right' ? 'text-right' : 'text-left'} ${className}`}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(k, defaultDir)}
        className={`inline-flex items-center gap-1 uppercase tracking-[0.04em] ${active ? 'text-ink' : 'hover:text-ink-2'}`}
      >
        {children}
        <span aria-hidden className="w-2 text-[9px]">{active ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
      </button>
    </th>
  );
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

export function Button({ children, onClick, kind = 'default', disabled, type = 'button', title }: {
  children: ReactNode;
  onClick?: () => void;
  kind?: 'default' | 'primary' | 'danger' | 'ghost';
  disabled?: boolean;
  type?: 'button' | 'submit';
  title?: string;
}) {
  const cls = {
    default: 'border-line-strong text-ink hover:bg-panel-2',
    primary: 'border-pos bg-pos text-white hover:opacity-90',
    danger: 'border-neg/60 text-neg hover:bg-neg-soft',
    ghost: 'border-transparent text-muted hover:text-ink-2',
  }[kind];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`rounded-sm border px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${cls}`}
    >
      {children}
    </button>
  );
}

export function Field({ label, children, hint, className = '' }: { label: string; children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <span className="text-[11px] uppercase tracking-wider text-muted">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-muted">{hint}</span>}
    </label>
  );
}

export const inputCls =
  'w-full min-w-0 rounded-sm border border-line bg-bg px-2 py-1 text-[13px] text-ink placeholder:text-muted focus:border-ink-2';

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputCls} ${props.className ?? ''}`} />;
}

export function Select<T extends string>({ value, onChange, options, ariaLabel }: {
  value: T;
  onChange: (v: T) => void;
  options: readonly { value: T; label: string }[];
  ariaLabel?: string;
}) {
  return (
    <select aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value as T)} className={inputCls}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

export function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return <div role="alert" className="rounded-sm border border-neg/60 bg-neg-soft px-2 py-1 text-xs text-ink">{error}</div>;
}

/** Number input that yields number | null. */
export function NumberInput({ value, onChange, min, step = 'any', placeholder, ariaLabel }: {
  value: number | null;
  onChange: (v: number | null) => void;
  min?: number;
  step?: string;
  placeholder?: string;
  ariaLabel?: string;
}) {
  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={ariaLabel}
      min={min}
      step={step}
      placeholder={placeholder}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
      className={`${inputCls} num text-right`}
    />
  );
}

/** <input type="datetime-local"> value from an ISO string, in local time. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

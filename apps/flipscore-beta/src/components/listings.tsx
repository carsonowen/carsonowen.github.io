import type { ListingStatus, ListingVerdict, MediaGrade, SleeveGrade, WriteMode } from '../types';
import { GRADE_LABEL } from '../lib/grades';

/** Verdicts are always icon + label, never colour alone. */
const VERDICT: Record<ListingVerdict, { icon: string; label: string; cls: string; title: string }> = {
  underpriced: { icon: '▲', label: 'UNDERPRICED', cls: 'text-pos border-pos/50', title: 'Below the recommended range: money left on the table' },
  'in-line': { icon: '●', label: 'IN LINE', cls: 'text-ink-2 border-line-strong', title: 'Inside the recommended range' },
  overpriced: { icon: '▼', label: 'OVERPRICED', cls: 'text-warn border-warn/50', title: 'Above the recommended range: may sit unsold' },
  stale: { icon: '⧗', label: 'STALE', cls: 'text-warn border-warn/50', title: 'Listed past the stale threshold with no price change' },
  'cant-judge': { icon: '?', label: "CAN'T JUDGE", cls: 'text-muted border-line', title: 'Not enough market data to judge. See the reason.' },
};

export function VerdictChip({ verdict }: { verdict: ListingVerdict }) {
  const v = VERDICT[verdict];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-sm border px-1 text-[10px] font-semibold tracking-wide ${v.cls}`} title={v.title}>
      <span aria-hidden>{v.icon}</span>
      {v.label}
    </span>
  );
}

export const VERDICT_ORDER: readonly ListingVerdict[] = ['underpriced', 'overpriced', 'stale', 'in-line', 'cant-judge'];

export function GradeTag({ media, sleeve }: { media: MediaGrade | null; sleeve: SleeveGrade | null }) {
  return (
    <span className="num whitespace-nowrap text-[11px]" title={`Media ${media ? GRADE_LABEL[media] : 'not set'} · Sleeve ${sleeve ? GRADE_LABEL[sleeve] : 'not set'}`}>
      <span className="text-ink">{media ? GRADE_LABEL[media] : '—'}</span>
      <span className="text-muted"> / {sleeve ? GRADE_LABEL[sleeve] : '—'}</span>
    </span>
  );
}

const STATUS_CLS: Record<ListingStatus, string> = {
  'for-sale': 'text-ink', draft: 'text-ink-2', expired: 'text-warn', sold: 'text-muted', suspended: 'text-neg', removed: 'text-muted', other: 'text-muted',
};

export function ListingStatusTag({ status, label }: { status: ListingStatus; label: string }) {
  return <span className={`whitespace-nowrap text-[11px] uppercase tracking-wide ${STATUS_CLS[status]}`}>{label}</span>;
}

/** The persistent banner: whether approving sends anything. */
export function WriteModeBanner({ mode, web = false }: { mode: WriteMode; web?: boolean }) {
  if (mode === 'live') {
    return (
      <span className="font-semibold text-neg">
        ● Marketplace writes LIVE: approving a change in Review sends it to Discogs.
      </span>
    );
  }
  if (mode === 'dry-run') {
    return (
      <span>
        ⚠ Marketplace writes are DRY RUNS: approving shows the exact request and sends nothing
        {web ? <> (turn writes on in <a href="#/setup" className="underline">Setup</a>).</> : ' (MARKETPLACE_WRITES_ENABLED=false).'}
      </span>
    );
  }
  return <span>⚠ Marketplace writes: demo. Nothing is ever sent to Discogs.</span>;
}

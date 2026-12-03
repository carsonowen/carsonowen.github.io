import type { DropSourceRef, SourceEvent, SourceEventKind, SourceHealth } from '../types';
import { relTime } from '../lib/format';
import { Money } from './ui';

/** Status is always icon + label, never colour alone. */
const HEALTH: Record<SourceHealth, { icon: string; label: string; cls: string; title: string }> = {
  ok: { icon: '●', label: 'OK', cls: 'text-live', title: 'Last poll succeeded' },
  waiting: { icon: '○', label: 'WAITING', cls: 'text-ink-2', title: 'Enabled; first poll pending' },
  'backing-off': { icon: '◐', label: 'BACKING OFF', cls: 'text-warn', title: 'Recent 429/403 or error; next poll pushed back' },
  blocked: { icon: '⊘', label: 'BLOCKED', cls: 'text-neg', title: 'Auto-disabled after repeated 429/403' },
  'robots-disallowed': { icon: '⊘', label: 'ROBOTS: NO', cls: 'text-neg', title: 'robots.txt disallows the feed' },
  paused: { icon: '‖', label: 'PAUSED', cls: 'text-warn', title: 'Enabled, but the monitor cannot run (e.g. no contact email)' },
  disabled: { icon: '–', label: 'DISABLED', cls: 'text-muted', title: 'enabled: false in drop_sources.json' },
  manual: { icon: '✎', label: 'MANUAL', cls: 'text-ink-2', title: 'Never fetched; leads are added by hand' },
};

export function SourceHealthBadge({ health }: { health: SourceHealth }) {
  const h = HEALTH[health];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold tracking-wide ${h.cls}`} title={h.title}>
      <span aria-hidden>{h.icon}</span>
      {h.label}
    </span>
  );
}

export const EVENT_LABEL: Record<SourceEventKind, string> = {
  new_product: 'NEW',
  new_variant: 'NEW VARIANT',
  back_in_stock: 'RESTOCK',
  price_change: 'PRICE',
  sold_out: 'SOLD OUT',
};

export function EventKindBadge({ kind }: { kind: SourceEventKind }) {
  const cls =
    kind === 'new_product' || kind === 'new_variant' || kind === 'back_in_stock'
      ? 'border-live/60 text-live'
      : kind === 'sold_out'
        ? 'border-line text-muted'
        : 'border-line-strong text-ink-2';
  return <span className={`inline-block whitespace-nowrap rounded-sm border px-1 text-[10px] tracking-wide ${cls}`}>{EVENT_LABEL[kind]}</span>;
}

/** "◉ monitor · new" under a drop: where it came from. Names the source only when it isn't the store itself. */
export function SourceTag({ source, now, storeName }: { source: DropSourceRef; now?: Date; storeName?: string }) {
  const monitor = source.via === 'monitor';
  const showName = source.sourceName !== storeName;
  return (
    <span
      className="inline-flex max-w-full items-center gap-1 truncate text-[11px] text-muted"
      title={`${monitor ? 'Found by the drop monitor' : 'Lead entered by hand'} from ${source.sourceName}${now ? `, ${relTime(source.detectedAt, now)}` : ''}`}
    >
      <span aria-hidden className={monitor ? 'text-live' : ''}>{monitor ? '◉' : '✎'}</span>
      <span className="truncate">
        {monitor ? 'monitor' : 'lead'}
        {showName ? ` · ${source.sourceName}` : ''}
        {monitor && source.firstEvent ? ` · ${EVENT_LABEL[source.firstEvent].toLowerCase()}` : ''}
      </span>
    </span>
  );
}

/** A feed of store events. Links to the drop each one created or updated. */
export function EventList({ events, now, showSource = true, empty }: {
  events: readonly SourceEvent[];
  now: Date;
  showSource?: boolean;
  empty: string;
}) {
  if (!events.length) return <p className="p-3 text-[12px] text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-line">
      {events.map((e) => (
        <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-1.5 text-[12px]">
          <span className="num w-[72px] shrink-0 text-muted" title={e.detectedAt}>{relTime(e.detectedAt, now)}</span>
          <span className="w-[84px] shrink-0"><EventKindBadge kind={e.kind} /></span>
          <span className="min-w-[min(100%,240px)] flex-1 truncate">
            {e.productTitle}
            {e.variantTitle && !/^default title$/i.test(e.variantTitle) && <span className="text-muted"> · {e.variantTitle}</span>}
          </span>
          <span className="num whitespace-nowrap">
            {e.previousPrice !== null && (
              <>
                <Money value={e.previousPrice} className="text-muted line-through" /> →{' '}
              </>
            )}
            <Money value={e.price} />
            {!e.available && e.kind !== 'sold_out' && <span className="text-muted"> · not yet available</span>}
          </span>
          {showSource && <span className="truncate text-muted">{e.sourceName}</span>}
          <span className="whitespace-nowrap">
            {e.dropId ? (
              <a className="underline decoration-dotted hover:text-ink" href={`#/drops/${encodeURIComponent(e.dropId)}`}>drop →</a>
            ) : (
              <span className="text-muted" title="Price changes and sell-outs of products already in the baseline don't create drops">no drop</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

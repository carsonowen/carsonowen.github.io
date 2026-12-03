import { useMemo, useState } from 'react';
import { useAutoRefresh, useQuery, useRepository } from '../data/RepositoryContext';
import { dropEconomics, type DropEconomics } from '../lib/derive';
import { intFmt, relTime } from '../lib/format';
import type { Confidence, DropStatus, FlipScore, ScoredDrop } from '../types';
import {
  Button, Chip, ConfidenceDots, DropStatusBadge, ErrorBox, FilterGroup, Loading, Money, PLATFORM_LABEL,
  PredictedRange, ProbBar, PurchaseLimitBadge, RangeStrip, SortTh, useSort,
} from '../components/ui';
import { SourceTag } from '../components/sources';
import { AddDropPanel } from './AddDropPanel';

interface Row {
  sd: ScoredDrop;
  score: FlipScore | null;
  econ: DropEconomics | null;
}

type ConfFilter = Confidence | 'unscored';
/** Where a drop came from: the monitor, a hand-entered lead, or added by hand. */
type Origin = 'monitor' | 'lead' | 'hand';
const originOf = (sd: ScoredDrop): Origin => sd.drop.source?.via ?? 'hand';

const STATUS_RANK: Record<DropStatus, number> = { live: 0, upcoming: 1, 'sold-out': 2 };
const CONF_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };
/** A call worth a look: likely to profit, and not resting on thin evidence. */
const isStrong = (r: Row) => !!r.score && r.score.probabilityOfProfit >= 0.7 && r.score.confidence !== 'low';

export function DropsScreen() {
  useAutoRefresh(60_000);
  const state = useQuery((r) => r.listScoredDrops(), []);
  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error') return <ErrorBox error={state.error} />;
  return <DropsTable drops={state.data} />;
}

function DropsTable({ drops }: { drops: readonly ScoredDrop[] }) {
  const now = useRepository().asOf();
  const [statuses, setStatuses] = useState<Set<DropStatus>>(new Set(['live', 'upcoming']));
  const [confs, setConfs] = useState<Set<ConfFilter>>(new Set(['high', 'medium', 'low', 'unscored']));
  const [origins, setOrigins] = useState<Set<Origin>>(new Set(['monitor', 'lead', 'hand']));
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);

  const all = useMemo<Row[]>(
    () => drops.map((sd) => ({ sd, score: sd.score, econ: sd.score ? dropEconomics({ drop: sd.drop, score: sd.score }) : null })),
    [drops],
  );
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(({ sd, score }) => {
      if (!statuses.has(sd.drop.status) || !confs.has(score?.confidence ?? 'unscored') || !origins.has(originOf(sd))) return false;
      if (!q) return true;
      const r = sd.drop.release;
      return `${r.artist} ${r.title} ${r.variant} ${r.label} ${sd.drop.storeName} ${sd.drop.source?.sourceName ?? ''}`.toLowerCase().includes(q);
    });
  }, [all, statuses, confs, origins, query]);

  const NONE = Number.NEGATIVE_INFINITY;
  const { sorted, sort, toggle } = useSort(
    rows,
    {
      when: ({ sd }) => STATUS_RANK[sd.drop.status] * 1e13 + Math.abs(Date.parse(sd.drop.dropTime) - now.getTime()),
      release: ({ sd }) => `${sd.drop.release.artist} ${sd.drop.release.title}`,
      store: ({ sd }) => sd.drop.storeName,
      retail: ({ sd }) => sd.drop.retailPrice,
      limit: ({ sd }) => sd.drop.purchaseLimit?.max ?? 0,
      net: ({ econ }) => econ?.outcome.marginLow ?? NONE,
      prob: ({ score }) => score?.probabilityOfProfit ?? NONE,
      conf: ({ score }) => (score ? CONF_RANK[score.confidence] + score.probabilityOfProfit / 10 : NONE),
    },
    { key: 'when', dir: 'asc' },
  );

  const domain = Math.min(
    150,
    Math.max(20, ...rows.flatMap((r) => (r.econ ? [Math.abs(r.econ.outcome.marginLow), Math.abs(r.econ.outcome.marginHigh)] : []))),
  );
  const counts = {
    live: all.filter((r) => r.sd.drop.status === 'live').length,
    upcoming: all.filter((r) => r.sd.drop.status === 'upcoming').length,
    strongOpen: all.filter((r) => r.sd.drop.status !== 'sold-out' && isStrong(r)).length,
    foundToday: all.filter((r) => r.sd.drop.source?.via === 'monitor' && now.getTime() - Date.parse(r.sd.drop.source.detectedAt) < 86_400_000).length,
  };
  const toggleIn = <T,>(set: Set<T>, v: T) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    return next;
  };
  const scoredFor = PLATFORM_LABEL[drops.find((d) => d.score)?.score?.scoredFor ?? 'discogs'];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <h1 className="text-base font-semibold">Drops</h1>
        <span className="min-w-0 text-ink-2">
          <span className="num text-live">{counts.live}</span> live · <span className="num">{counts.upcoming}</span> upcoming ·{' '}
          <span className="num text-pos">{counts.strongOpen}</span> open drops ≥70% with medium+ confidence ·{' '}
          <a href="#/sources" className="hover:underline"><span className="num text-live">{counts.foundToday}</span> found by the monitor in 24h</a>
        </span>
        <span className="ml-auto">
          {!adding && <Button kind="primary" onClick={() => setAdding(true)}>+ Add drop</Button>}
        </span>
      </div>

      {adding && <AddDropPanel onClose={() => setAdding(false)} />}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <FilterGroup label="Status">
          {(['live', 'upcoming', 'sold-out'] as const).map((s) => (
            <Chip key={s} active={statuses.has(s)} onClick={() => setStatuses(toggleIn(statuses, s))}>
              {s === 'sold-out' ? 'sold out' : s}
            </Chip>
          ))}
        </FilterGroup>
        <FilterGroup label="Confidence">
          {(['high', 'medium', 'low'] as const).map((c) => (
            <Chip key={c} active={confs.has(c)} onClick={() => setConfs(toggleIn(confs, c))}>
              <span className="inline-flex items-center gap-1.5">
                <ConfidenceDots level={c} /> {c}
              </span>
            </Chip>
          ))}
          <Chip active={confs.has('unscored')} onClick={() => setConfs(toggleIn(confs, 'unscored'))}>unscored</Chip>
        </FilterGroup>
        <FilterGroup label="Found by">
          {([['monitor', 'monitor'], ['lead', 'leads'], ['hand', 'added by you']] as const).map(([o, label]) => (
            <Chip key={o} active={origins.has(o)} onClick={() => setOrigins(toggleIn(origins, o))}>{label}</Chip>
          ))}
        </FilterGroup>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter artist, title, store…"
          aria-label="Filter drops"
          className="w-56 rounded-sm border border-line bg-panel px-2 py-1 text-xs placeholder:text-muted"
        />
        <span className="min-w-0 text-[11px] text-muted md:ml-auto">
          Net = profit per copy after {scoredFor} fees, postage, supplies and cost (retail + inbound ship). Range is the 80% band.
        </span>
      </div>

      {drops.length === 0 && !adding && (
        <div className="rounded-md border border-line bg-panel p-6 text-center text-ink-2">
          No drops yet. <button className="underline" onClick={() => setAdding(true)}>Add one from a store URL</button>.
        </div>
      )}

      <DropCards rows={sorted} now={now} domain={domain} />

      <div className="hidden overflow-x-auto rounded-md border border-line bg-panel md:block">
        <table className="grid-table min-w-[1060px]">
          <thead>
            <tr>
              <SortTh k="when" sort={sort} onSort={toggle} defaultDir="asc">When</SortTh>
              <SortTh k="release" sort={sort} onSort={toggle} defaultDir="asc">Release</SortTh>
              <SortTh k="store" sort={sort} onSort={toggle} defaultDir="asc">Store</SortTh>
              <SortTh k="retail" sort={sort} onSort={toggle} align="right">Retail</SortTh>
              <SortTh k="limit" sort={sort} onSort={toggle}>Limit</SortTh>
              <SortTh k="net" sort={sort} onSort={toggle} align="right">Predicted net / copy</SortTh>
              <SortTh k="prob" sort={sort} onSort={toggle}>P(profit)</SortTh>
              <SortTh k="conf" sort={sort} onSort={toggle}>Conf</SortTh>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => {
              const { sd, score, econ } = row;
              const r = sd.drop.release;
              const href = `#/drops/${encodeURIComponent(sd.drop.id)}`;
              return (
                <tr
                  key={sd.drop.id}
                  className={`cursor-pointer ${sd.drop.status === 'sold-out' ? 'opacity-60' : ''}`}
                  onClick={() => (window.location.hash = href.slice(1))}
                >
                  <td className={`w-[120px] border-l-2 ${isStrong(row) && sd.drop.status !== 'sold-out' ? 'border-l-pos' : 'border-l-transparent'}`}>
                    <div><DropStatusBadge status={sd.drop.status} /></div>
                    <div className="num text-left text-[11px] text-muted">{relTime(sd.drop.dropTime, now)}</div>
                  </td>
                  <td className="max-w-[340px]">
                    <a href={href} className="block truncate hover:underline" onClick={(e) => e.stopPropagation()}>
                      <span className="font-semibold">{r.artist}</span> <span className="text-muted">—</span> {r.title}
                    </a>
                    <div className="truncate text-[11px] text-muted">
                      {r.variant || 'variant ?'} · {r.label || 'label ?'} · {r.pressingSize ? `/${intFmt(r.pressingSize)}` : 'run ?'}
                    </div>
                  </td>
                  <td className="max-w-[220px] text-ink-2">
                    <div className="truncate">{sd.drop.storeName}</div>
                    {sd.drop.source && <div className="truncate"><SourceTag source={sd.drop.source} now={now} storeName={sd.drop.storeName} /></div>}
                  </td>
                  <td className="text-right"><Money value={sd.drop.retailPrice} /></td>
                  <td><PurchaseLimitBadge limit={sd.drop.purchaseLimit} compact /></td>
                  {score && econ ? (
                    <>
                      <td className="text-right">
                        <span className="inline-flex items-center gap-3">
                          <PredictedRange low={econ.outcome.marginLow} high={econ.outcome.marginHigh} confidence={score.confidence} signed tone showConfidence={false} />
                          <RangeStrip low={econ.outcome.marginLow} high={econ.outcome.marginHigh} domain={domain} />
                        </span>
                      </td>
                      <td><ProbBar p={score.probabilityOfProfit} /></td>
                      <td><ConfidenceDots level={score.confidence} /></td>
                    </>
                  ) : (
                    <td colSpan={3} className="text-[11px] text-muted">
                      <span className="text-ink-2">Unscored.</span> {sd.unscoredReason}
                    </td>
                  )}
                </tr>
              );
            })}
            {sorted.length === 0 && drops.length > 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-muted">No drops match these filters.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Phone layout: the same facts as the table, stacked so nothing needs a sideways scroll. */
function DropCards({ rows, now, domain }: { rows: readonly Row[]; now: Date; domain: number }) {
  return (
    <ul className="space-y-2 md:hidden">
      {rows.map((row) => {
        const { sd, score, econ } = row;
        const r = sd.drop.release;
        const strong = isStrong(row) && sd.drop.status !== 'sold-out';
        return (
          <li key={sd.drop.id}>
            <a
              href={`#/drops/${encodeURIComponent(sd.drop.id)}`}
              className={`block rounded-md border border-line border-l-2 bg-panel px-3 py-2 ${strong ? 'border-l-pos' : ''} ${
                sd.drop.status === 'sold-out' ? 'opacity-60' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-2">
                  <DropStatusBadge status={sd.drop.status} />
                  <span className="font-mono text-muted">{relTime(sd.drop.dropTime, now)}</span>
                </span>
                <span className="inline-flex items-center gap-2 truncate text-muted">
                  <PurchaseLimitBadge limit={sd.drop.purchaseLimit} compact /> {sd.drop.storeName}
                </span>
              </div>
              <div className="mt-0.5 truncate">
                <span className="font-semibold">{r.artist}</span> <span className="text-muted">—</span> {r.title}
              </div>
              <div className="truncate text-[11px] text-muted">
                {r.variant || 'variant ?'} · {r.pressingSize ? `/${intFmt(r.pressingSize)}` : 'run ?'} · retail <Money value={sd.drop.retailPrice} />
              </div>
              {sd.drop.source && <div className="truncate"><SourceTag source={sd.drop.source} now={now} storeName={sd.drop.storeName} /></div>}
              {score && econ ? (
                <>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <PredictedRange low={econ.outcome.marginLow} high={econ.outcome.marginHigh} confidence={score.confidence} signed tone />
                    <RangeStrip low={econ.outcome.marginLow} high={econ.outcome.marginHigh} domain={domain} width={72} />
                  </div>
                  <div className="mt-1"><ProbBar p={score.probabilityOfProfit} width={120} /></div>
                </>
              ) : (
                <div className="mt-1 text-[11px] text-muted">Unscored. {sd.unscoredReason}</div>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

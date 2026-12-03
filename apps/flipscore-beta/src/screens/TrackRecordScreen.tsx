import { useMemo, useState } from 'react';
import { useMutation, useQuery, useRepository } from '../data/RepositoryContext';
import {
  calibration, calledProfit, effectivePredictions, inRange, isHit, summarize, wilson, CALL_THRESHOLD,
  type CalibrationBucket, type GroupStats, type TrackSummary,
} from '../lib/derive';
import { isoDay, pct, usd } from '../lib/format';
import type { Confidence, ListingJudgment, ListingVerdict, Prediction, PredictionOutcome } from '../types';
import { VerdictChip, VERDICT_ORDER } from '../components/listings';
import { listingHref } from './ListingsScreen';
import { CalibrationChart } from '../components/charts';
import {
  Button, Chip, ConfidenceDots, ErrorBox, FilterGroup, Loading, Money, Panel, PredictedRange, ProbBar, SortTh, Stat, useSort,
} from '../components/ui';

const SOURCE_LABEL: Record<PredictionOutcome['source'], string> = {
  'own-sale': 'your sale',
  'market-30d-median': '30-day market median',
  'discogs-suggestion-30d': 'Discogs suggestion at 30 days',
};

/** Record market outcomes for drops old enough to judge (live mode only). */
function ResolveButton() {
  const repo = useRepository();
  const [report, setReport] = useState<string | null>(null);
  const resolve = useMutation((r) => r.resolveDueOutcomes());
  if (repo.isMock) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        disabled={resolve.busy}
        title="For drops at least 30 days old that you didn't sell yourself, record the market outcome from Discogs"
        onClick={async () => {
          const r = await resolve.run();
          if (r) {
            setReport(
              r.resolved === 0 && r.skipped.length === 0
                ? 'Nothing due yet.'
                : `Resolved ${r.resolved}.${r.skipped.length ? ` Skipped ${r.skipped.length}: ${r.skipped.map((x) => x.reason).join(' ')}` : ''}`,
            );
          }
        }}
      >
        {resolve.busy ? 'Resolving…' : 'Resolve due outcomes'}
      </Button>
      {report && <span className="text-[11px] text-ink-2">{report}</span>}
      {resolve.error && <span className="text-[11px] text-neg">{resolve.error}</span>}
    </span>
  );
}

/** Stated ranges are 80% intervals, so ~80% of outcomes should land inside. */
const COVERAGE_TARGET = 0.8;

export function TrackRecordScreen() {
  const state = useQuery((r) => r.listPredictions(), []);
  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error') return <ErrorBox error={state.error} />;
  return <TrackRecord predictions={state.data} />;
}

// ---------------------------------------------------------------------------

function overconfidenceAbove50(buckets: readonly CalibrationBucket[]): number | null {
  const upper = buckets.filter((b) => b.n > 0 && b.meanPredicted! >= 0.5);
  const n = upper.reduce((s, b) => s + b.n, 0);
  if (!n) return null;
  return upper.reduce((s, b) => s + (b.meanPredicted! - b.observed!) * b.n, 0) / n;
}

function Headline({ s, buckets }: { s: TrackSummary; buckets: readonly CalibrationBucket[] }) {
  if (!s.n) return <p className="text-ink-2">No resolved predictions yet.</p>;
  const naive = 1 - (s.baseRate ?? 0);
  const over = overconfidenceAbove50(buckets);
  const cov = s.coverage ?? 0;
  const parts: string[] = [
    `Across ${s.n} resolved calls the model got the direction right ${pct(s.hitRate!)} of the time. A naive "never buy" rule would have scored ${pct(naive)}.`,
  ];
  if (Math.abs(cov - COVERAGE_TARGET) >= 0.05) {
    parts.push(
      `Its 80% ranges caught the actual price ${pct(cov)} of the time, so they are ${cov < COVERAGE_TARGET ? 'too narrow' : 'too wide'} overall.`,
    );
  } else parts.push(`Its 80% ranges caught the actual price ${pct(cov)} of the time, which is about right.`);
  if (over !== null && over > 0.04) parts.push(`When it leans "profit" it runs about ${Math.round(over * 100)} points overconfident.`);
  else if (over !== null && over < -0.04) parts.push(`When it leans "profit" it is about ${Math.round(-over * 100)} points too cautious.`);
  return <p className="max-w-[920px] text-[14px] leading-relaxed text-ink">{parts.join(' ')}</p>;
}

function CoverageBar({ value, width = 120 }: { value: number; width?: number }) {
  const t = COVERAGE_TARGET * width;
  return (
    <span className="inline-flex items-center gap-2" title={`${pct(value)} of outcomes inside the stated range (target ${pct(COVERAGE_TARGET)})`}>
      <svg width={width} height={12} aria-hidden>
        <rect y={3} width={width} height={6} rx={1.5} fill="var(--mid)" />
        <rect y={3} width={Math.max(2, value * width)} height={6} rx={1.5} fill="var(--text-2)" />
        <line x1={t} x2={t} y1={0} y2={12} stroke="var(--text)" strokeWidth={1.5} />
      </svg>
      <span className="num w-9 text-ink-2">{pct(value)}</span>
    </span>
  );
}

function rangeVerdict(g: GroupStats): string {
  if (g.coverage === null || g.n < 5) return 'too few to judge';
  if (g.coverage < COVERAGE_TARGET - 0.1) return 'ranges too narrow (overconfident)';
  if (g.coverage > COVERAGE_TARGET + 0.1) return 'ranges too wide (underconfident)';
  return 'ranges about right';
}

// ---------------------------------------------------------------------------

function TrackRecord({ predictions: all }: { predictions: readonly Prediction[] }) {
  // Each drop counts once, via its latest score; earlier scores stay in the audit trail.
  const predictions = useMemo(() => effectivePredictions(all), [all]);
  const superseded = all.length - predictions.length;
  const s = useMemo(() => summarize(predictions), [predictions]);
  const buckets = useMemo(() => calibration(predictions, 5), [predictions]);
  const resolved = predictions.filter((p) => p.outcome);
  const hitCi = s.n ? wilson(s.hits, s.n) : null;
  const skill = s.brier !== null && s.brierBaseline ? 1 - s.brier / s.brierBaseline : null;

  const confidentMisses = resolved
    .filter((p) => isHit(p) === false)
    .sort((a, b) => Math.abs(b.score.probabilityOfProfit - 0.5) - Math.abs(a.score.probabilityOfProfit - 0.5))
    .slice(0, 5);

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-baseline gap-x-4">
          <h1 className="text-base font-semibold">Track record</h1>
          <ResolveButton />
        </div>
        <Headline s={s} buckets={buckets} />
        <p className="text-[11px] text-muted">
          Every flip score is logged when it's made and never edited. Outcomes are appended once: your own sale price if you
          bought it, otherwise the market's median sale ~30 days after the drop. A call is “profit” when P(profit) ≥{' '}
          {pct(CALL_THRESHOLD)}.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
        <Stat label="Directional hit rate" sub={hitCi ? `${s.hits}/${s.n} · 95% CI ${pct(hitCi.lo)}–${pct(hitCi.hi)}` : undefined}>
          <span className="num">{s.hitRate !== null ? pct(s.hitRate) : 'n/a'}</span>
          <span className="ml-2 text-xs text-muted">vs {pct(1 - (s.baseRate ?? 0))} never-buy</span>
        </Stat>
        <Stat label="Range coverage" sub={`${s.covered}/${s.n} inside the 80% range`}>
          {s.coverage !== null ? <CoverageBar value={s.coverage} /> : 'n/a'}
        </Stat>
        <Stat label="Brier score" sub={s.brierBaseline !== null ? `base-rate guess: ${s.brierBaseline.toFixed(3)} · lower is better` : undefined}>
          <span className="num">{s.brier !== null ? s.brier.toFixed(3) : 'n/a'}</span>
          {skill !== null && <span className="ml-2 text-xs text-muted">skill {pct(skill)}</span>}
        </Stat>
        <Stat label="Realized net · your sales" sub={`${s.ownSales} records sold, after fees`}>
          <Money value={s.realizedNet} signed tone />
        </Stat>
        <Stat label="If you'd bought every call" sub={`hypothetical · ${s.followCount} calls at 30-day market`}>
          <Money value={s.followNet} signed tone />
        </Stat>
        <Stat label="Awaiting outcome" sub={`of ${s.total} logged`}>
          <span className="num">{s.pending}</span>
        </Stat>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-5">
        <Panel title="Calibration: when it said X%, how often did it profit?" className="xl:col-span-3">
          <div className="flex flex-wrap gap-4 p-3">
            <div className="min-w-[280px] flex-1 basis-[340px]">
              <CalibrationChart buckets={buckets} />
            </div>
            <div className="min-w-[240px] flex-1 basis-[240px] space-y-2">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th className="text-left">Said</th>
                    <th className="text-right">n</th>
                    <th className="text-right">Avg said</th>
                    <th className="text-right">Profited</th>
                    <th className="text-right">Gap</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((b) => {
                    const gap = b.n ? b.observed! - b.meanPredicted! : null;
                    return (
                      <tr key={b.lo}>
                        <td className="num text-left text-ink-2">{pct(b.lo)}–{pct(b.hi)}</td>
                        <td className="num">{b.n}</td>
                        <td className="num">{b.n ? pct(b.meanPredicted!) : 'n/a'}</td>
                        <td className="num">{b.n ? pct(b.observed!) : 'n/a'}</td>
                        <td className={`num ${gap === null ? '' : Math.abs(gap) < 0.05 ? 'text-ink-2' : gap < 0 ? 'text-neg' : 'text-pos'}`}>
                          {gap === null ? 'n/a' : `${gap > 0 ? '+' : gap < 0 ? '−' : ''}${Math.abs(Math.round(gap * 100))} pts`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="text-[11px] leading-relaxed text-muted">
                Points on the dashed line mean the stated probability matched reality. Below the line means overconfident:
                it said 70%, fewer than 70% profited. Vertical bars are 95% intervals, and with buckets this small they're
                wide, so read the trend, not single points. The bottom strip shows how many calls fell in each bucket.
              </p>
            </div>
          </div>
        </Panel>

        <div className="space-y-3 xl:col-span-2">
          <Panel title="By confidence level">
            <table className="grid-table">
              <thead>
                <tr>
                  <th className="text-left">Conf</th>
                  <th className="text-right">n</th>
                  <th className="text-left">Hit rate</th>
                  <th className="text-left">Range coverage</th>
                </tr>
              </thead>
              <tbody>
                {(['high', 'medium', 'low'] as Confidence[]).map((c) => {
                  const g = s.byConfidence[c];
                  return (
                    <tr key={c}>
                      <td><ConfidenceDots level={c} withLabel /></td>
                      <td className="num">{g.n}</td>
                      <td>{g.hitRate !== null ? <ProbBar p={g.hitRate} width={56} /> : 'n/a'}</td>
                      <td>
                        {g.coverage !== null ? <CoverageBar value={g.coverage} width={64} /> : 'n/a'}
                        <div className="text-[10px] text-muted">{rangeVerdict(g)}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="px-3 py-2 text-[11px] text-muted">
              Coverage tick marks the 80% target. If high-confidence ranges miss more often than that, the model is
              claiming more certainty than it has.
            </p>
          </Panel>

          <Panel title="Confident and wrong">
            <ul className="divide-y divide-line">
              {confidentMisses.map((p) => (
                <li key={p.id} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate">
                      <span className="font-semibold">{p.release.artist}</span> <span className="text-muted">—</span> {p.release.title}
                    </span>
                    <ProbBar p={p.score.probabilityOfProfit} width={48} />
                  </div>
                  <div className="text-[11px] text-ink-2">
                    Called {calledProfit(p) ? 'profit' : 'no profit'} · sold <Money value={p.outcome!.salePrice} /> · net{' '}
                    <Money value={p.outcome!.realizedNet} signed tone />
                    {p.outcome!.note && <span className="text-muted"> · {p.outcome!.note}</span>}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>

      <Ledger predictions={predictions} />
      {superseded > 0 && (
        <p className="text-[11px] text-muted">
          {superseded} earlier score{superseded === 1 ? '' : 's'} superseded by a rescore {superseded === 1 ? 'is' : 'are'} kept in the audit trail but not counted.
        </p>
      )}

      <ListingAdvice />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Listing advice: was the repricing advice any good?
// ---------------------------------------------------------------------------

const medianOf = (xs: readonly number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

function ListingAdvice() {
  const state = useQuery((r) => r.listJudgments(), []);
  if (state.status !== 'ready') return null;
  const all = state.data;
  if (all.length === 0) {
    return (
      <Panel title="Listing advice">
        <p className="p-3 text-[12px] text-muted">No listing judgments yet. Import your Discogs listings from the Listings screen.</p>
      </Panel>
    );
  }
  return <ListingAdviceBody all={all} />;
}

function ListingAdviceBody({ all }: { all: readonly ListingJudgment[] }) {
  const resolved = all.filter((j) => j.outcome).sort((a, b) => b.judgedAt.localeCompare(a.judgedAt));
  const sold = resolved.filter((j) => j.outcome!.kind === 'sold' && j.outcome!.withinRange !== null);
  const inRange = sold.filter((j) => j.outcome!.withinRange).length;
  const repriced = resolved.filter((j) => j.outcome!.kind === 'repriced');
  const followed = repriced.filter((j) => j.outcome!.followedAdvice);
  // After a reprice that followed the advice, did the listing then sell? (the next judgment's outcome)
  const byKey = new Map<string, ListingJudgment[]>();
  for (const j of all) byKey.set(j.listingKey, [...(byKey.get(j.listingKey) ?? []), j]);
  const soldAfterFollow = followed.filter((j) => (byKey.get(j.listingKey) ?? []).some((n) => n.judgedAt > j.judgedAt && n.outcome?.kind === 'sold')).length;
  const daysByVerdict = new Map<ListingVerdict, number[]>();
  for (const j of resolved) if (j.outcome!.kind === 'sold') daysByVerdict.set(j.verdict, [...(daysByVerdict.get(j.verdict) ?? []), j.outcome!.daysAfterJudgment]);

  return (
    <Panel title="Listing advice: was the pricing advice any good?">
      <div className="grid grid-cols-2 gap-2 p-3 lg:grid-cols-4">
        <Stat label="Judgments logged" sub={`${resolved.length} with an outcome so far`}><span className="num">{all.length}</span></Stat>
        <Stat label="Sold inside the range" sub={`${inRange}/${sold.length} sales · the range is an 80% range`}>
          {sold.length ? <CoverageBar value={inRange / sold.length} /> : <span className="text-sm text-muted">no sales yet</span>}
        </Stat>
        <Stat label="Repriced to the advice" sub={`${followed.length} of ${repriced.length} price changes`}>
          <span className="num">{repriced.length ? pct(followed.length / repriced.length) : 'n/a'}</span>
        </Stat>
        <Stat label="Sold after following it" sub="listings repriced to the advice that have since sold">
          <span className="num">{followed.length ? `${soldAfterFollow}/${followed.length}` : 'n/a'}</span>
        </Stat>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 px-3 pb-2 text-[12px] text-ink-2">
        <span className="text-[11px] uppercase tracking-wider text-muted">Median days to sell, by verdict</span>
        {VERDICT_ORDER.map((v) => {
          const m = medianOf(daysByVerdict.get(v) ?? []);
          return m === null ? null : <span key={v} className="inline-flex items-center gap-1.5"><VerdictChip verdict={v} /> <span className="num">{Math.round(m)}d</span> <span className="text-muted">(n={daysByVerdict.get(v)!.length})</span></span>;
        })}
      </div>
      <div className="overflow-x-auto border-t border-line">
        <table className="grid-table min-w-[820px]">
          <thead>
            <tr>
              <th className="text-left">Judged</th>
              <th className="text-left">Listing</th>
              <th className="text-left">Verdict</th>
              <th className="text-right">Price then</th>
              <th className="text-right">Range</th>
              <th className="text-left">What happened</th>
              <th className="text-left">In range?</th>
            </tr>
          </thead>
          <tbody>
            {resolved.slice(0, 40).map((j) => (
              <tr key={j.id}>
                <td className="num !text-left text-ink-2">{isoDay(j.judgedAt)}</td>
                <td className="max-w-[260px] truncate"><a className="hover:underline" href={listingHref(j.listingKey)}>{j.item.artist} — {j.item.title}</a></td>
                <td><VerdictChip verdict={j.verdict} /></td>
                <td className="text-right"><Money value={j.price.value} /></td>
                <td className="num text-right text-ink-2">{j.recommendedLow !== null ? `${usd(j.recommendedLow, { whole: true })}–${usd(j.recommendedHigh!, { whole: true })}` : '—'}</td>
                <td className="text-[12px]">
                  {j.outcome!.kind === 'sold' ? 'sold' : j.outcome!.kind === 'repriced' ? 'repriced' : 'expired'}
                  {j.outcome!.price !== null && <> at <Money value={j.outcome!.price} /></>} after {j.outcome!.daysAfterJudgment}d
                  {j.outcome!.followedAdvice && <span className="text-pos"> · followed the advice</span>}
                  {j.outcome!.via === 'flipscore' && <span className="text-muted"> · approved here</span>}
                </td>
                <td className="text-[12px]">{j.outcome!.withinRange === null ? <span className="text-muted">—</span> : j.outcome!.withinRange ? '✓ yes' : <span className="text-warn">✗ no</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-3 py-2 text-[11px] text-muted">
        Every listing judgment is logged once and never edited; when the listing sells, is repriced (here or on Discogs) or expires, that is
        appended once. A fair test needs volume: with a handful of sales these numbers mean little.
      </p>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

type Verdict = 'resolved' | 'hits' | 'misses' | 'pending' | 'all';

function OutcomeStrip({ p, width = 110 }: { p: Prediction; width?: number }) {
  const { predictedLow: lo, predictedHigh: hi } = p.score;
  const actual = p.outcome?.salePrice;
  const min = Math.min(lo, actual ?? lo) * 0.85;
  const max = Math.max(hi, actual ?? hi) * 1.1;
  const x = (v: number) => ((v - min) / (max - min)) * width;
  return (
    <svg width={width} height={12} aria-hidden className="shrink-0">
      <rect x={x(lo)} y={3} width={x(hi) - x(lo)} height={6} rx={1.5} fill="var(--mid)" />
      {actual !== undefined && (
        <circle cx={x(actual)} cy={6} r={4} fill={p.outcome!.profited ? 'var(--pos)' : 'var(--neg)'} stroke="var(--panel)" strokeWidth={1.5} />
      )}
    </svg>
  );
}

function Ledger({ predictions }: { predictions: readonly Prediction[] }) {
  const [verdict, setVerdict] = useState<Verdict>('resolved');
  const [conf, setConf] = useState<Confidence | 'all'>('all');
  const rows = useMemo(
    () =>
      predictions.filter((p) => {
        if (conf !== 'all' && p.score.confidence !== conf) return false;
        const h = isHit(p);
        if (verdict === 'hits') return h === true;
        if (verdict === 'misses') return h === false;
        if (verdict === 'pending') return h === null;
        if (verdict === 'resolved') return h !== null;
        return true;
      }),
    [predictions, verdict, conf],
  );
  const { sorted, sort, toggle } = useSort(
    rows,
    {
      date: (p) => p.predictedAt,
      release: (p) => `${p.release.artist} ${p.release.title}`,
      prob: (p) => p.score.probabilityOfProfit,
      net: (p) => p.outcome?.realizedNet ?? Number.NEGATIVE_INFINITY,
    },
    { key: 'date', dir: 'desc' },
  );

  return (
    <Panel
      title={`Ledger: every prediction · showing ${rows.length} of ${predictions.length}`}
      right={
        <div className="flex flex-wrap items-center gap-3">
          <FilterGroup label="Result">
            {(['resolved', 'hits', 'misses', 'pending', 'all'] as const).map((v) => (
              <Chip key={v} active={verdict === v} onClick={() => setVerdict(v)}>{v}</Chip>
            ))}
          </FilterGroup>
          <FilterGroup label="Conf">
            {(['all', 'high', 'medium', 'low'] as const).map((c) => (
              <Chip key={c} active={conf === c} onClick={() => setConf(c)}>{c}</Chip>
            ))}
          </FilterGroup>
        </div>
      }
    >
      <div className="max-h-[640px] overflow-auto">
        <table className="grid-table min-w-[1180px]">
          <thead>
            <tr>
              <SortTh k="date" sort={sort} onSort={toggle}>Logged</SortTh>
              <SortTh k="release" sort={sort} onSort={toggle} defaultDir="asc">Release</SortTh>
              <SortTh k="prob" sort={sort} onSort={toggle}>Said P(profit)</SortTh>
              <th className="text-right">Predicted sale (80%)</th>
              <th className="text-left">Actual vs range</th>
              <th className="text-right">Actual</th>
              <SortTh k="net" sort={sort} onSort={toggle} align="right">Net</SortTh>
              <th className="text-left">Result</th>
              <th className="text-left">Outcome source</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => {
              const h = isHit(p);
              const ir = inRange(p);
              return (
                <tr key={p.id}>
                  <td className="num text-left text-ink-2">{isoDay(p.predictedAt)}</td>
                  <td className="max-w-[260px]">
                    <div className="truncate">
                      <span className="font-semibold">{p.release.artist}</span> <span className="text-muted">—</span> {p.release.title}
                    </div>
                    <div className="truncate text-[11px] text-muted">
                      {p.release.variant} · cost {usd(p.costBasis)}
                    </div>
                  </td>
                  <td><ProbBar p={p.score.probabilityOfProfit} width={56} /></td>
                  <td className="text-right">
                    <PredictedRange low={p.score.predictedLow} high={p.score.predictedHigh} confidence={p.score.confidence} />
                  </td>
                  <td>
                    <span className="inline-flex items-center gap-2">
                      <OutcomeStrip p={p} />
                      {ir !== null && <span className={`text-[10px] ${ir ? 'text-muted' : 'text-ink-2'}`}>{ir ? 'inside' : 'outside'}</span>}
                    </span>
                  </td>
                  <td className="text-right">{p.outcome ? <Money value={p.outcome.salePrice} /> : <span className="text-muted">n/a</span>}</td>
                  <td className="text-right">{p.outcome ? <Money value={p.outcome.realizedNet} signed tone /> : <span className="text-muted">n/a</span>}</td>
                  <td>
                    {h === null ? (
                      <span className="text-[11px] text-muted">○ pending</span>
                    ) : h ? (
                      <span className="text-[11px] text-ink">✓ hit</span>
                    ) : (
                      <span className="text-[11px] font-semibold text-neg">✗ miss</span>
                    )}
                  </td>
                  <td className="max-w-[300px] text-[11px] text-ink-2">
                    {p.outcome ? (
                      <>
                        {SOURCE_LABEL[p.outcome.source]} · {isoDay(p.outcome.recordedAt)}
                        {p.outcome.note && <div className="truncate text-muted" title={p.outcome.note}>{p.outcome.note}</div>}
                      </>
                    ) : (
                      <span className="text-muted">n/a</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

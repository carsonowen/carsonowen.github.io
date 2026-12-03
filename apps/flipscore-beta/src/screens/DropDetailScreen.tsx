import { useState } from 'react';
import { useMutation, useQuery, useRepository } from '../data/RepositoryContext';
import { dropEconomics, waterfallCase } from '../lib/derive';
import { fmtDate, fmtDateTime, intFmt, isoDay, pct, relTime, usd } from '../lib/format';
import type { Comparable, DropStatus, FlipScore, Platform, PurchaseLimitScope, ScoredDrop } from '../types';
import { EvidenceChart, FeeWaterfall } from '../components/charts';
import { DiscogsLinker } from '../components/DiscogsLinker';
import { EventList } from '../components/sources';
import {
  Button, Chip, ConfidenceDots, DropStatusBadge, ErrorBox, Field, FormError, Loading, Money, NumberInput, Panel,
  PLATFORM_LABEL, PlatformTag, PredictedRange, ProbBar, PurchaseLimitBadge, Select, Stat, TextInput, toLocalInput,
} from '../components/ui';

export function DropDetailScreen({ id }: { id: string }) {
  const state = useQuery((r) => r.getScoredDrop(id), [id]);
  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error') return <ErrorBox error={state.error} />;
  if (!state.data) {
    return (
      <div className="p-6 text-ink-2">
        No drop with id <span className="num">{id}</span>. <a className="underline" href="#/drops">Back to drops</a>
      </div>
    );
  }
  return <DropDetail sd={state.data} />;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** Without a known limit, let the planner go this high (with a warning). */
const UNKNOWN_LIMIT_CAP = 10;

function DropDetail({ sd }: { sd: ScoredDrop }) {
  const repo = useRepository();
  const now = repo.asOf();
  const { drop, score } = sd;
  const r = drop.release;
  const [editing, setEditing] = useState(false);
  const rescore = useMutation((rp, id: string) => rp.rescoreDrop(id));

  return (
    <div className="space-y-3">
      <a href="#/drops" className="text-xs text-muted hover:text-ink-2">← Drops</a>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <DropStatusBadge status={drop.status} />
            <span className="num text-muted">{fmtDateTime(drop.dropTime)} · {relTime(drop.dropTime, now)}</span>
            <PurchaseLimitBadge limit={drop.purchaseLimit} />
          </div>
          <h1 className="mt-1 text-xl font-semibold leading-tight">
            {r.artist} <span className="text-muted">—</span> {r.title}
          </h1>
          <div className="mt-0.5 text-ink-2">
            {r.variant || 'variant ?'} · {r.label || 'label ?'} · {r.pressingSize ? `pressing of ${intFmt(r.pressingSize)}` : 'pressing size unannounced'}
            {' '}· releases {fmtDate(r.releaseDate)}
            {r.discogsMasterId && <span className="num text-muted"> · discogs m{r.discogsMasterId}</span>}
            {r.discogsReleaseId && <span className="num text-muted"> · r{r.discogsReleaseId}</span>}
          </div>
          <div className="mt-0.5 text-xs text-muted">
            {drop.storeName}
            {drop.storeUrl && (
              <>
                {' · '}
                {repo.isMock ? (
                  <span className="font-mono">{drop.storeUrl}</span>
                ) : (
                  <a className="font-mono underline decoration-dotted hover:text-ink-2" href={drop.storeUrl} target="_blank" rel="noreferrer noopener">{drop.storeUrl}</a>
                )}
              </>
            )}
          </div>
          {drop.source && (
            <div className="mt-0.5 text-[11px] text-muted">
              {drop.source.via === 'monitor'
                ? <>Found by the drop monitor at <a href="#/sources" className="underline decoration-dotted hover:text-ink-2">{drop.source.sourceName}</a></>
                : <>Lead from <a href="#/sources" className="underline decoration-dotted hover:text-ink-2">{drop.source.sourceName}</a>, entered by hand</>}
              {' '}· {relTime(drop.source.detectedAt, now)}
            </div>
          )}
          {drop.purchaseLimit?.evidence && (
            <div className="mt-0.5 text-[11px] text-muted">
              Limit {drop.purchaseLimit.source === 'parsed' ? 'read from the store page' : 'entered by you'}: “{drop.purchaseLimit.evidence}”
            </div>
          )}
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="text-right">
            <div className="text-[11px] uppercase tracking-wider text-muted">Retail</div>
            <Money value={drop.retailPrice} className="text-xl" />
          </div>
          <div className="flex gap-2">
            <Button onClick={() => setEditing((v) => !v)}>{editing ? 'Close edit' : 'Edit'}</Button>
            {!repo.isMock && (
              <Button onClick={() => void rescore.run(drop.id)} disabled={rescore.busy} title="Fetch fresh evidence and log a new prediction">
                {rescore.busy ? 'Scoring…' : score ? 'Rescore' : 'Score'}
              </Button>
            )}
          </div>
        </div>
      </div>
      <FormError error={rescore.error} />

      {editing && <EditDrop sd={sd} onDone={() => setEditing(false)} />}

      {score ? <Scored sd={sd} score={score} /> : <Unscored sd={sd} />}

      {drop.source?.via === 'monitor' && <DropEvents dropId={drop.id} now={now} />}
    </div>
  );
}

/** What the monitor saw happen to this variant at the store. */
function DropEvents({ dropId, now }: { dropId: string; now: Date }) {
  const events = useQuery((r) => r.listSourceEvents({ dropId }), [dropId]);
  if (events.status !== 'ready') return null;
  return (
    <Panel title="Store events for this variant">
      <EventList events={events.data} now={now} showSource={false} empty="No events recorded." />
    </Panel>
  );
}

// ---------------------------------------------------------------------------

function Unscored({ sd }: { sd: ScoredDrop }) {
  const repo = useRepository();
  const link = useMutation((rp, masterId: number | null, releaseId: number | null) =>
    rp.updateDrop(sd.drop.id, { release: { discogsMasterId: masterId, discogsReleaseId: releaseId } }).then(() => rp.rescoreDrop(sd.drop.id)),
  );
  const r = sd.drop.release;
  return (
    <Panel title="Not scored yet">
      <div className="space-y-3 p-3">
        <p className="text-ink-2">{sd.unscoredReason}</p>
        {!repo.isMock && (
          <>
            <DiscogsLinker
              initialQuery={`${r.artist} ${r.title}`}
              current={{ masterId: r.discogsMasterId, releaseId: r.discogsReleaseId }}
              onLink={(l) => void link.run(l.masterId, l.releaseId)}
            />
            {link.busy && <p className="text-xs text-muted">Linking and scoring… (Discogs rate limits make this take a few seconds.)</p>}
            <FormError error={link.error} />
          </>
        )}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------

function Scored({ sd, score }: { sd: ScoredDrop; score: FlipScore }) {
  const { drop } = sd;
  const [platform, setPlatform] = useState<Platform>(score.scoredFor);
  const limit = drop.purchaseLimit?.max ?? null;
  const [qty, setQty] = useState(1);
  const scored = dropEconomics({ drop, score }, score.scoredFor, qty);
  const econ = platform === score.scoredFor ? scored : dropEconomics({ drop, score }, platform, qty);
  const lowCase = waterfallCase(score.predictedLow, econ.costBasis, platform);
  const highCase = waterfallCase(score.predictedHigh, econ.costBasis, platform);

  return (
    <>
      {/* Score */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Predicted sale price / copy (80% range)" sub={<ConfidenceDots level={score.confidence} withLabel />}>
          <PredictedRange low={score.predictedLow} high={score.predictedHigh} confidence={score.confidence} showConfidence={false} />
        </Stat>
        <Stat label={`Net profit / copy · ${PLATFORM_LABEL[score.scoredFor]}`} sub={<ConfidenceDots level={score.confidence} withLabel />}>
          <PredictedRange low={scored.outcome.marginLow} high={scored.outcome.marginHigh} confidence={score.confidence} signed tone showConfidence={false} />
        </Stat>
        <Stat label="Probability of profit" sub={`scored for ${PLATFORM_LABEL[score.scoredFor]}, buying 1`}>
          <ProbBar p={score.probabilityOfProfit} width={140} />
        </Stat>
        <Stat
          label={`Break-even sale price · ${PLATFORM_LABEL[score.scoredFor]}`}
          sub={`${scored.compSalesAboveBreakEven} of ${scored.compSalesTotal} price observations cleared it`}
        >
          <Money value={scored.breakEven} />
        </Stat>
      </div>

      <QuantityPlanner sd={sd} score={score} qty={qty} setQty={setQty} limit={limit} />

      {/* Evidence */}
      <Panel title="Where the evidence sits">
        <div className="p-3">
          {score.comparables.some((c) => c.sales.length) ? (
            <EvidenceChart
              artist={drop.release.artist}
              comparables={score.comparables}
              predictedLow={score.predictedLow}
              predictedHigh={score.predictedHigh}
              confidence={score.confidence}
              breakEven={scored.breakEven}
              retail={drop.retailPrice}
            />
          ) : (
            <p className="text-muted">No price observations to plot.</p>
          )}
        </div>
      </Panel>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-5">
        <div className="space-y-3 lg:col-span-2">
          <Panel title="Reasoning">
            <p className="p-3 leading-relaxed text-ink-2">{score.reasoning}</p>
          </Panel>
          {score.confidence === 'low' && score.whatWouldHaveToBeTrue.length > 0 && (
            <section className="rounded-md border border-warn/60 bg-panel">
              <header className="border-b border-line px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-warn">
                ⚠ Low-confidence call: what would have to be true
              </header>
              <ul className="list-disc space-y-1.5 py-3 pl-8 pr-3 text-ink-2">
                {score.whatWouldHaveToBeTrue.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
              <p className="border-t border-line px-3 py-2 text-[11px] text-muted">
                The range is wide because the evidence is thin, not because the upside is big. Size the bet accordingly.
              </p>
            </section>
          )}
        </div>

        <div className="lg:col-span-3">
          <Panel
            title={`Fee waterfall · per copy${qty > 1 ? ` (buying ${qty})` : ''}`}
            right={
              <div className="flex gap-1">
                {(['discogs', 'ebay'] as const).map((p) => (
                  <Chip key={p} active={platform === p} onClick={() => setPlatform(p)}>{PLATFORM_LABEL[p]}</Chip>
                ))}
              </div>
            }
          >
            {platform !== score.scoredFor && (
              <p className="border-b border-line px-3 py-1.5 text-[11px] text-muted">
                Probability of profit is scored for {PLATFORM_LABEL[score.scoredFor]}. On {PLATFORM_LABEL[platform]}, break-even is{' '}
                <Money value={econ.breakEven} />.
              </p>
            )}
            <FeeWaterfall
              lowCase={lowCase}
              highCase={highCase}
              confidence={score.confidence}
              costNote={
                <span className="text-muted">
                  retail {usd(drop.retailPrice)} + inbound ship {usd(econ.costBasis - drop.retailPrice)}{qty > 1 ? ` (split over ${qty})` : ''}
                </span>
              }
            />
          </Panel>
        </div>
      </div>

      <Panel title={`Comparables (${score.comparables.length}): what the prediction was derived from`}>
        <div className="overflow-x-auto">
          <table className="grid-table min-w-[900px]">
            <thead>
              <tr>
                <th className="text-left">Pressing</th>
                <th className="text-right">Run</th>
                <th className="text-left">Similarity</th>
                <th className="text-right">Listed / have / want</th>
                <th className="text-right">Median</th>
                <th className="text-left">Price evidence (date · price · kind · platform)</th>
              </tr>
            </thead>
            <tbody>
              {score.comparables.map((c, i) => <ComparableRow key={i} c={c} breakEven={scored.breakEven} />)}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------------------
// How many to buy
// ---------------------------------------------------------------------------

function QuantityPlanner({ sd, score, qty, setQty, limit }: {
  sd: ScoredDrop;
  score: FlipScore;
  qty: number;
  setQty: (n: number) => void;
  limit: number | null;
}) {
  const { drop } = sd;
  const max = limit ?? UNKNOWN_LIMIT_CAP;
  const e = dropEconomics({ drop, score }, score.scoredFor, qty);
  const totalLow = Math.round(e.outcome.marginLow * qty * 100) / 100;
  const totalHigh = Math.round(e.outcome.marginHigh * qty * 100) / 100;
  const market = score.market;
  const run = drop.release.pressingSize;
  const [logging, setLogging] = useState(false);

  const warnings: string[] = [];
  if (limit === null) warnings.push('No purchase limit found for this drop. Check the store page before buying more than one.');
  if (run && qty / run >= 0.01) warnings.push(`${qty} copies is ${pct(qty / run, 1)} of a ${intFmt(run)} run. You'd be a visible share of the supply.`);
  if (market?.numForSale !== null && market?.numForSale !== undefined && qty > 1) {
    warnings.push(`${intFmt(market.numForSale)} already listed on Discogs. Selling ${qty} more may take longer or pull the price down. The range above doesn't model that.`);
  }
  if (qty > 1 && score.confidence === 'low') warnings.push('Low-confidence call: buying several multiplies a guess.');

  return (
    <Panel
      title="How many?"
      right={<span className="text-[11px] text-muted">{limit ? <>store limit <PurchaseLimitBadge limit={drop.purchaseLimit} /></> : 'limit unknown'}</span>}
    >
      <div className="flex flex-wrap items-start gap-x-8 gap-y-3 p-3">
        <div className="flex items-center gap-2">
          <Button onClick={() => setQty(Math.max(1, qty - 1))} disabled={qty <= 1}>−</Button>
          <span className="num w-8 text-center text-lg">{qty}</span>
          <Button onClick={() => setQty(Math.min(max, qty + 1))} disabled={qty >= max} title={qty >= max ? (limit ? `Store limit: ${limit}` : 'Cap without a known limit') : undefined}>+</Button>
          <span className="text-[11px] text-muted">of {limit ?? `${UNKNOWN_LIMIT_CAP} (no limit known)`}</span>
        </div>
        <div className="grid grid-cols-2 gap-x-8 gap-y-1 sm:grid-cols-4">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted">Outlay</div>
            <Money value={e.costBasis * qty} />
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted">Cost / copy</div>
            <Money value={e.costBasis} />
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted">Break-even / copy</div>
            <Money value={e.breakEven} />
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-muted">Net profit, all {qty}</div>
            <PredictedRange low={totalLow} high={totalHigh} confidence={score.confidence} signed tone />
          </div>
        </div>
        <div className="ml-auto">
          <Button kind="primary" onClick={() => setLogging((v) => !v)}>{logging ? 'Cancel' : `Bought it: log ${qty} to inventory`}</Button>
        </div>
      </div>
      {market && (
        <p className="border-t border-line px-3 py-1.5 text-[11px] text-muted">
          This pressing on Discogs: {market.numForSale ?? '?'} for sale
          {market.lowestPrice !== null && <> from <Money value={market.lowestPrice} /></>} · {market.have ?? '?'} have · {market.want ?? '?'} want
          {market.have && market.want ? <> · want/have {(market.want / market.have).toFixed(1)}×</> : null}
        </p>
      )}
      {warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 border-t border-line py-2 pl-7 pr-3 text-[12px] text-ink-2">
          {warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      {logging && <LogPurchase sd={sd} qty={qty} unitCost={e.costBasis} onDone={() => setLogging(false)} />}
    </Panel>
  );
}

function LogPurchase({ sd, qty, unitCost, onDone }: { sd: ScoredDrop; qty: number; unitCost: number; onDone: () => void }) {
  const [quantity, setQuantity] = useState<number | null>(qty);
  const [cost, setCost] = useState<number | null>(unitCost);
  const [platform, setPlatform] = useState<Platform>('discogs');
  const [date, setDate] = useState(toLocalInput(new Date().toISOString()));
  const add = useMutation((r, q: number, c: number) =>
    r.addLot({ release: sd.drop.release, quantity: q, unitCost: c, purchaseDate: new Date(date).toISOString(), platform, listedPrice: null, dropId: sd.drop.id }),
  );
  const over = sd.drop.purchaseLimit && quantity !== null && quantity > sd.drop.purchaseLimit.max;
  return (
    <div className="space-y-2 border-t border-line p-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Quantity bought"><NumberInput value={quantity} onChange={setQuantity} min={1} step="1" /></Field>
        <Field label="Cost per copy ($)" hint="incl. tax & your share of shipping"><NumberInput value={cost} onChange={setCost} min={0} /></Field>
        <Field label="Will sell on">
          <Select<Platform> value={platform} onChange={setPlatform} options={[{ value: 'discogs', label: 'Discogs' }, { value: 'ebay', label: 'eBay' }]} />
        </Field>
        <Field label="Purchased"><TextInput type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      {over && <p className="text-[12px] text-warn">That's more than the store's limit of {sd.drop.purchaseLimit!.max} per {sd.drop.purchaseLimit!.scope}.</p>}
      <FormError error={add.error} />
      <div className="flex gap-2">
        <Button
          kind="primary"
          disabled={!quantity || quantity < 1 || cost === null || add.busy}
          onClick={async () => {
            const lot = await add.run(Math.round(quantity!), cost!);
            if (lot) {
              onDone();
              window.location.hash = '#/inventory';
            }
          }}
        >
          {add.busy ? 'Saving…' : 'Add to inventory'}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

function EditDrop({ sd, onDone }: { sd: ScoredDrop; onDone: () => void }) {
  const d = sd.drop;
  const [status, setStatus] = useState<DropStatus>(d.status);
  const [dropTime, setDropTime] = useState(toLocalInput(d.dropTime));
  const [retail, setRetail] = useState<number | null>(d.retailPrice);
  const [pressing, setPressing] = useState<number | null>(d.release.pressingSize);
  const [limitMax, setLimitMax] = useState<number | null>(d.purchaseLimit?.max ?? null);
  const [limitScope, setLimitScope] = useState<PurchaseLimitScope>(d.purchaseLimit?.scope ?? 'customer');
  const save = useMutation((r) => {
    const limitChanged = limitMax !== (d.purchaseLimit?.max ?? null) || limitScope !== (d.purchaseLimit?.scope ?? 'customer');
    return r.updateDrop(d.id, {
      status,
      dropTime: new Date(dropTime).toISOString(),
      retailPrice: retail ?? d.retailPrice,
      release: { pressingSize: pressing === null ? null : Math.round(pressing) },
      purchaseLimit:
        limitMax === null || limitMax < 1
          ? null
          : limitChanged
            ? { max: Math.round(limitMax), scope: limitScope, source: 'manual', evidence: null }
            : d.purchaseLimit,
    });
  });
  return (
    <Panel title="Edit drop" right={<span className="text-[11px] text-muted">Changing retail or pressing size? Rescore afterwards.</span>}>
      <div className="space-y-3 p-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          <Field label="Status">
            <Select<DropStatus> value={status} onChange={setStatus} options={[{ value: 'upcoming', label: 'Upcoming' }, { value: 'live', label: 'Live' }, { value: 'sold-out', label: 'Sold out' }]} />
          </Field>
          <Field label="Drop time"><TextInput type="datetime-local" value={dropTime} onChange={(e) => setDropTime(e.target.value)} /></Field>
          <Field label="Retail ($)"><NumberInput value={retail} onChange={setRetail} min={0} /></Field>
          <Field label="Pressing size"><NumberInput value={pressing} onChange={setPressing} min={1} step="1" /></Field>
          <Field label="Limit (max)"><NumberInput value={limitMax} onChange={setLimitMax} min={1} step="1" /></Field>
          <Field label="Limit per">
            <Select<PurchaseLimitScope>
              value={limitScope}
              onChange={setLimitScope}
              options={[{ value: 'customer', label: 'customer' }, { value: 'household', label: 'household' }, { value: 'order', label: 'order' }, { value: 'account', label: 'account' }]}
            />
          </Field>
        </div>
        <FormError error={save.error} />
        <Button kind="primary" disabled={save.busy} onClick={async () => { if (await save.run()) onDone(); }}>
          {save.busy ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------

const KIND_SHORT = { sold: 'SOLD', suggested: 'SUGG', asking: 'ASK' } as const;

function ComparableRow({ c, breakEven }: { c: Comparable; breakEven: number }) {
  const prices = c.sales.map((s) => s.price);
  const m = c.market;
  return (
    <tr className="align-top">
      <td className="max-w-[280px]">
        <div className="truncate">
          {c.url ? (
            <a href={c.url} target="_blank" rel="noreferrer noopener" className="hover:underline">
              <span className="font-semibold">{c.release.artist}</span> <span className="text-muted">—</span> {c.release.title}
            </a>
          ) : (
            <>
              <span className="font-semibold">{c.release.artist}</span> <span className="text-muted">—</span> {c.release.title}
            </>
          )}
        </div>
        <div className="truncate text-[11px] text-muted" title={c.release.variant}>
          {c.release.variant || 'variant ?'} {c.release.label && `· ${c.release.label}`} · {c.release.releaseDate.slice(0, 4)}
        </div>
      </td>
      <td className="num text-ink-2">{c.release.pressingSize ? intFmt(c.release.pressingSize) : '?'}</td>
      <td>
        <span className="inline-flex items-center gap-2">
          <svg width={60} height={8} aria-hidden>
            <rect width={60} height={6} y={1} rx={1.5} fill="var(--mid)" />
            <rect width={c.similarity * 60} height={6} y={1} rx={1.5} fill="var(--text-2)" />
          </svg>
          <span className="num text-ink-2">{c.similarity.toFixed(2)}</span>
        </span>
      </td>
      <td className="num text-ink-2">{m ? `${m.numForSale ?? '?'} / ${m.have ?? '?'} / ${m.want ?? '?'}` : 'n/a'}</td>
      <td className="text-right">{prices.length ? <Money value={median(prices)} /> : <span className="text-muted">n/a</span>}</td>
      <td>
        <div className="flex flex-wrap gap-1">
          {c.sales.length === 0 && <span className="text-[11px] text-muted">no price data</span>}
          {c.sales.map((s, j) => (
            <span
              key={j}
              className={`inline-flex items-center gap-1 rounded-sm border px-1 py-px font-mono text-[11px] ${
                s.price >= breakEven ? 'border-pos/40' : 'border-neg/40'
              } ${s.kind === 'asking' ? 'border-dashed' : ''}`}
              title={`${s.kind}${s.condition ? ` · ${s.condition}` : ''} · ${s.price >= breakEven ? 'cleared' : 'below'} break-even`}
            >
              <span className="text-muted">{isoDay(s.date)}</span>
              <span>{usd(s.price)}</span>
              <span className="text-[9px] text-muted">{KIND_SHORT[s.kind]}</span>
              <PlatformTag platform={s.platform} />
            </span>
          ))}
        </div>
      </td>
    </tr>
  );
}

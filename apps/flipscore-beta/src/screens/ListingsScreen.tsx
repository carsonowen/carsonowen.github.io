import { useEffect, useMemo, useState } from 'react';
import { useAutoRefresh, useMutation, useQuery, useRepository } from '../data/RepositoryContext';
import { DEFAULT_COST_ASSUMPTIONS } from '../lib/assumptions';
import { waterfallCase } from '../lib/derive';
import { breakEvenPrice, roundCents } from '../lib/economics';
import { fmtDateTime, intFmt, isoDay, relTime } from '../lib/format';
import { MEDIA_KIND_LABEL, MEDIA_KINDS, mediaKind, type MediaKind } from '../lib/formats';
import { editRefusal, GRADE_LABEL } from '../lib/grades';
import { suggestedAction } from '../lib/judge';
import type { ImportReport, ListingChangeKind, ListingDetail, ListingRow, ListingVerdict, MarketplaceStatus } from '../types';
import { FeeWaterfall, ListingEvidenceChart } from '../components/charts';
import { GradeTag, ListingStatusTag, VerdictChip, VERDICT_ORDER } from '../components/listings';
import {
  Button, Chip, ErrorBox, Field, FilterGroup, FormError, Loading, Money, NumberInput, Panel, PredictedRange, SortTh, Stat, TextInput,
  toLocalInput, useSort,
} from '../components/ui';

const SIGNAL_LABEL = { estimate: 'estimate', lowest: 'lowest', competition: 'competition', 'have-want': 'have/want', 'own-sales': 'your sales', age: 'age', data: 'data' } as const;
type StatusFilter = 'for-sale' | 'other' | 'sold';

export const listingHref = (key: string) => `#/listings/${encodeURIComponent(key)}`;

/** The year a listing was posted, for the "Listed" filter. */
const yearOf = (r: ListingRow) => r.listing.postedAt?.slice(0, 4) ?? 'unknown';

function toggled<T>(s: ReadonlySet<T>, v: T): ReadonlySet<T> {
  const n = new Set(s);
  if (n.has(v)) n.delete(v);
  else n.add(v);
  return n;
}

export function ListingsScreen({ selected }: { selected: string | null }) {
  useAutoRefresh(15_000);
  const status = useQuery((r) => r.marketplaceStatus(), []);
  const rows = useQuery((r) => r.listListings(), []);
  if (rows.status === 'loading' || status.status === 'loading') return <Loading />;
  if (rows.status === 'error') return <ErrorBox error={rows.error} />;
  if (status.status === 'error') return <ErrorBox error={status.error} />;
  return (
    <>
      <Listings rows={rows.data} status={status.data} />
      {selected && <ListingDrawer listingKey={selected} />}
    </>
  );
}

function Listings({ rows, status }: { rows: readonly ListingRow[]; status: MarketplaceStatus }) {
  const repo = useRepository();
  const isOther = (r: ListingRow) => r.listing.status !== 'for-sale' && r.listing.status !== 'sold';
  // Open on drafts & expired when nothing is live (e.g. between relists).
  const [show, setShow] = useState<StatusFilter>(() =>
    rows.some((r) => r.listing.status === 'for-sale') || !rows.some(isOther) ? 'for-sale' : 'other');
  const [verdicts, setVerdicts] = useState<ReadonlySet<ListingVerdict>>(new Set());
  const [kinds, setKinds] = useState<ReadonlySet<MediaKind>>(new Set());
  const [years, setYears] = useState<ReadonlySet<string>>(new Set());
  const imp = useMutation((r) => r.importListings());

  // Format and year scope the whole screen: stats, tabs, Needs cost and the table.
  const kindOk = (r: ListingRow) => kinds.size === 0 || kinds.has(mediaKind(r.listing.item.format));
  const yearOk = (r: ListingRow) => years.size === 0 || years.has(yearOf(r));
  const scoped = rows.filter((r) => kindOk(r) && yearOk(r));
  const filtered = kinds.size > 0 || years.size > 0;
  // Each filter's counts respect the other filter.
  const kindCount = (k: MediaKind) => rows.filter((r) => yearOk(r) && mediaKind(r.listing.item.format) === k).length;
  const yearList = [...new Set(rows.map(yearOf))].sort().reverse();
  const yearCount = (y: string) => rows.filter((r) => kindOk(r) && yearOf(r) === y).length;

  const forSale = scoped.filter((r) => r.listing.status === 'for-sale');
  const others = scoped.filter(isOther);
  // The first import can land after this screen opened on an empty For sale tab: follow the data until you pick a tab.
  const [picked, setPicked] = useState(false);
  useEffect(() => {
    if (!picked && show === 'for-sale' && forSale.length === 0 && others.length > 0) setShow('other');
  }, [picked, show, forSale.length, others.length]);
  const pick = (s: StatusFilter) => {
    setPicked(true);
    setShow(s);
  };
  const sold = scoped.filter((r) => r.listing.status === 'sold');
  const needsCost = scoped.filter((r) => !r.lotId && r.listing.status !== 'sold');
  // The stats and verdict counts follow the group being shown (For Sale when showing Sold).
  const pool = show === 'other' ? others : forSale;
  const poolName = show === 'other' ? 'Draft and Expired' : 'For Sale';
  const count = (v: ListingVerdict) => pool.filter((r) => r.judgment?.verdict === v).length;
  const onTable = roundCents(pool.reduce((s, r) => s + (r.judgment?.moneyLeftOnTable ?? 0), 0));
  const visible = scoped.filter((r) =>
    (show === 'for-sale' ? r.listing.status === 'for-sale' : show === 'sold' ? r.listing.status === 'sold' : isOther(r)) &&
    (verdicts.size === 0 || (r.judgment && verdicts.has(r.judgment.verdict))));

  const { sorted, sort, toggle } = useSort(
    visible,
    {
      release: (r) => `${r.listing.item.artist} ${r.listing.item.title}`,
      price: (r) => r.listing.price.value,
      money: (r) => r.judgment?.moneyLeftOnTable ?? -1,
      days: (r) => (r.listing.status !== 'for-sale' ? -1 : r.judgment?.daysListed ?? (r.listing.postedAt ? (repo.asOf().getTime() - Date.parse(r.listing.postedAt)) / 86_400_000 : -1)),
      net: (r) => r.judgment?.netAtCurrent ?? Number.NEGATIVE_INFINITY,
      forSale: (r) => r.judgment?.signals?.numForSale ?? -1,
    },
    { key: 'money', dir: 'desc' },
  );

  const toggleVerdict = (v: ListingVerdict) => setVerdicts((s) => toggled(s, v));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <h1 className="text-base font-semibold">Listings</h1>
        <span className="min-w-0 text-ink-2">
          {status.label}: <span className="num">{forSale.length}</span> for sale · <span className="num">{others.length}</span> drafts &amp; expired ·{' '}
          <span className="num">{needsCost.length}</span> need cost
          {filtered && <span className="text-muted"> · filtered: <span className="num">{scoped.length}</span> of <span className="num">{rows.length}</span></span>}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {status.judging && <span className="num text-[11px] text-ink-2">judging {status.judging.done}/{status.judging.total}…</span>}
          <Button
            kind="primary"
            disabled={imp.busy || status.importing || repo.isMock || !status.configured}
            title={repo.isMock ? 'Demo build: needs the live server' : !status.configured ? status.note : 'Pull every listing and your orders from Discogs, then judge each For Sale, Draft and Expired listing'}
            onClick={() => void imp.run()}
          >
            {imp.busy || status.importing ? 'Importing…' : `Import from ${status.label.replace(/ \(.*\)$/, '')}`}
          </Button>
        </span>
      </div>
      {!status.configured && <div className="rounded-md border border-warn/60 bg-panel px-3 py-2 text-[12px] text-warn">⚠ {status.note}</div>}
      <FormError error={imp.error} />

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Money left on the table" sub={`underpriced ${poolName} listings, at the recommended price, after fees`}>
          <Money value={onTable} className={onTable > 0 ? 'text-pos' : ''} />
        </Stat>
        <Stat label="Judged" sub={`${poolName} listings with enough data${show === 'other' ? '' : ` · stale after ${status.staleAfterDays}d`}`}>
          <span className="num">{pool.filter((r) => r.judgment && r.judgment.verdict !== 'cant-judge').length}</span>
          <span className="text-sm text-muted"> / {pool.length}</span>
        </Stat>
        <Stat label="Net at current prices" sub={pool.some((r) => r.costBasis === null) ? 'listings with a cost basis only' : `all ${poolName} listings`}>
          {pool.some((r) => r.judgment?.netAtCurrent != null)
            ? <Money value={roundCents(pool.reduce((s, r) => s + (r.judgment?.netAtCurrent ?? 0), 0))} signed tone />
            : <span className="text-sm text-muted">needs cost basis</span>}
        </Stat>
        <Stat label="Last import" sub={status.lastImport ? `${status.lastImport.listings} listings · ${status.lastImport.changes.length} changes` : 'never'}>
          <span className="text-sm">{status.lastImport ? relTime(status.lastImport.at, repo.asOf()) : '—'}</span>
        </Stat>
      </div>

      {status.lastImport && <ImportDiff report={status.lastImport} />}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <FilterGroup label="Format">
          {MEDIA_KINDS.filter((k) => kinds.has(k) || kindCount(k) > 0).map((k) => (
            <Chip key={k} active={kinds.has(k)} onClick={() => setKinds((s) => toggled(s, k))}>
              {MEDIA_KIND_LABEL[k]} <span className="num">{kindCount(k)}</span>
            </Chip>
          ))}
        </FilterGroup>
        <FilterGroup label="Listed">
          {yearList.map((y) => (
            <Chip key={y} active={years.has(y)} onClick={() => setYears((s) => toggled(s, y))}>
              {y === 'unknown' ? 'No date' : y} <span className="num">{yearCount(y)}</span>
            </Chip>
          ))}
        </FilterGroup>
        {filtered && (
          <button type="button" className="text-[12px] text-ink-2 underline underline-offset-2 hover:text-ink" onClick={() => { setKinds(new Set()); setYears(new Set()); }}>
            clear format &amp; year
          </button>
        )}
      </div>

      {needsCost.length > 0 && <NeedsCost rows={needsCost} />}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <FilterGroup label="Show">
          <Chip active={show === 'for-sale'} onClick={() => pick('for-sale')}>For sale ({forSale.length})</Chip>
          <Chip active={show === 'other'} onClick={() => pick('other')}>Drafts &amp; expired ({others.length})</Chip>
          <Chip active={show === 'sold'} onClick={() => pick('sold')}>Sold ({sold.length})</Chip>
        </FilterGroup>
        <FilterGroup label="Verdict">
          {VERDICT_ORDER.map((v) => (
            <Chip key={v} active={verdicts.has(v)} onClick={() => toggleVerdict(v)}>
              <VerdictChip verdict={v} /> <span className="num">{count(v)}</span>
            </Chip>
          ))}
        </FilterGroup>
      </div>

      <div className="overflow-x-auto rounded-md border border-line bg-panel">
        <table className="grid-table min-w-[1180px]">
          <thead>
            <tr>
              <SortTh k="release" sort={sort} onSort={toggle} defaultDir="asc">Release</SortTh>
              <th className="text-left">Grade</th>
              <SortTh k="price" sort={sort} onSort={toggle} align="right">My price</SortTh>
              <th className="text-right" title="Discogs' price suggestion for your grade: an estimate, not a sale price">Discogs est.</th>
              <th className="text-right" title="Lowest asking price, any condition">Lowest</th>
              <SortTh k="forSale" sort={sort} onSort={toggle} align="right"># for sale</SortTh>
              <SortTh k="days" sort={sort} onSort={toggle} align="right">Days listed</SortTh>
              <th className="text-left">Verdict</th>
              <SortTh k="net" sort={sort} onSort={toggle} align="right">Net now</SortTh>
              <SortTh k="money" sort={sort} onSort={toggle} align="right">Left on table</SortTh>
              <th className="text-left">Suggested action</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => <ListingTr key={r.key} r={r} />)}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={11} className="py-8 text-center text-muted">
                  {rows.length ? 'Nothing matches.' : repo.isMock ? 'No demo listings.' : 'No listings yet. Import from Discogs.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted">
        "Discogs est." is Discogs' price suggestion for your grade: Discogs' estimate from its sales history, not a sale price. "Lowest" is the
        cheapest copy for sale in any condition, so it may be a worse copy than yours. Net is per copy after fees, postage and supplies, and only
        where you've entered a cost basis.
      </p>
    </div>
  );
}

function ListingTr({ r }: { r: ListingRow }) {
  const j = r.judgment;
  const l = r.listing;
  const est = j?.signals?.estimates?.find((e) => e.grade === l.condition) ?? null;
  // Only a live listing's age means anything: a Draft or Expired one isn't being seen.
  const days = l.status === 'for-sale' ? (j?.daysListed ?? null) : null;
  return (
    <tr className="cursor-pointer" onClick={() => (window.location.hash = listingHref(r.key))}>
      <td className="max-w-[300px]">
        <div className="truncate"><span className="font-semibold">{l.item.artist}</span> <span className="text-muted">—</span> {l.item.title}</div>
        <div className="truncate text-[11px] text-muted">
          {l.item.format || 'format ?'} · <ListingStatusTag status={l.status} label={l.statusLabel} />
          {!r.lotId && l.status !== 'sold' && <span className="text-warn"> · needs cost</span>}
          {r.pendingProposalId && <span className="text-pos"> · change in review</span>}
        </div>
      </td>
      <td><GradeTag media={l.condition} sleeve={l.sleeveCondition} /></td>
      <td className="text-right"><Money value={l.price.value} />{l.price.currency !== 'USD' && <span className="text-[10px] text-muted"> {l.price.currency}</span>}</td>
      <td className="text-right">{est ? <Money value={est.price} className="text-ink-2" /> : <span className="text-muted">—</span>}</td>
      <td className="text-right">{j?.signals?.lowestListed ? <Money value={j.signals.lowestListed.price} className="text-ink-2" /> : <span className="text-muted">—</span>}</td>
      <td className="num text-right text-ink-2">{j?.signals?.numForSale ?? '—'}</td>
      <td className="text-right">
        {days === null ? <span className="text-muted">—</span> : <span className={`num ${j?.verdict === 'stale' ? 'text-warn' : 'text-ink-2'}`}>{days}d</span>}
      </td>
      <td>{j ? <VerdictChip verdict={j.verdict} /> : <span className="text-[11px] text-muted" title={r.judgmentNote ?? ''}>{r.judgmentNote ? 'not judged' : '—'}</span>}</td>
      <td className="text-right">{j?.netAtCurrent != null ? <Money value={j.netAtCurrent} signed tone /> : <span className="text-[11px] text-muted">{r.lotId ? '—' : 'needs cost'}</span>}</td>
      <td className="text-right">{j && j.moneyLeftOnTable > 0 ? <Money value={j.moneyLeftOnTable} className="text-pos" /> : <span className="text-muted">—</span>}</td>
      <td className="text-[12px]">{l.status === 'for-sale' || l.status === 'draft' || l.status === 'expired' ? suggestedAction(j) : '—'}</td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Last import: what changed
// ---------------------------------------------------------------------------

const CHANGE_LABEL: Record<ListingChangeKind, string> = {
  new: 'new', 'price-changed': 'price changed', 'now-sold': 'now sold', 'now-expired': 'now expired', 'status-changed': 'status changed', gone: 'no longer listed',
};

function ImportDiff({ report }: { report: ImportReport }) {
  const byKind = new Map<ListingChangeKind, number>();
  for (const c of report.changes) byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + 1);
  const first = report.changes.length === report.listings && report.changes.every((c) => c.kind === 'new');
  return (
    <details className="rounded-md border border-line bg-panel">
      <summary className="cursor-pointer px-3 py-2 text-[12px] text-ink-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider">Last import</span> {fmtDateTime(report.at)} ·{' '}
        {report.listings} listings over {report.pages} page{report.pages === 1 ? '' : 's'} ·{' '}
        {first ? 'first import' : report.changes.length ? [...byKind].map(([k, n]) => `${n} ${CHANGE_LABEL[k]}`).join(', ') : 'no changes'} ·{' '}
        {report.matched} matched to inventory · {report.orders.newSales} new sales from orders
      </summary>
      <div className="space-y-2 border-t border-line px-3 py-2 text-[12px]">
        {report.orders.newSales > 0 || report.orders.notes.length > 0 ? (
          <p className="text-ink-2">
            Orders: {report.orders.seen} paid orders read, {report.orders.newSales} new sale{report.orders.newSales === 1 ? '' : 's'},{' '}
            {report.orders.recordedToLots} recorded against inventory lots (and their flip-score outcomes), {report.orders.unmatched} with no lot.{' '}
            {report.orders.notes.join(' ')}
          </p>
        ) : null}
        {report.changes.length > 0 && !first && (
          <table className="grid-table">
            <thead><tr><th className="text-left">Change</th><th className="text-left">Listing</th><th className="text-left">Before</th><th className="text-left">After</th></tr></thead>
            <tbody>
              {report.changes.slice(0, 60).map((c) => (
                <tr key={`${c.kind}-${c.key}`}>
                  <td className="whitespace-nowrap text-ink-2">{CHANGE_LABEL[c.kind]}</td>
                  <td className="max-w-[320px] truncate"><a className="hover:underline" href={listingHref(c.key)}>{c.title}</a></td>
                  <td className="num text-muted">{c.before ?? '—'}</td>
                  <td className="num">{c.after ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Needs cost: listings that didn't match a lot
// ---------------------------------------------------------------------------

function NeedsCost({ rows }: { rows: readonly ListingRow[] }) {
  const groups = useMemo(() => {
    const m = new Map<string, ListingRow[]>();
    for (const r of rows) m.set(r.listing.item.itemId, [...(m.get(r.listing.item.itemId) ?? []), r]);
    return [...m.values()];
  }, [rows]);
  return (
    <details className="rounded-md border border-line bg-panel" open={groups.length <= 3}>
      <summary className="cursor-pointer border-b border-line px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-ink-2">
        Needs cost ({rows.length} listing{rows.length === 1 ? '' : 's'}, {groups.length} release{groups.length === 1 ? '' : 's'})
      </summary>
      <p className="px-3 pt-2 text-[12px] text-muted">
        These listings didn't match an inventory lot (by Discogs release id, then external_id). Enter what you paid and they get net profit
        figures. Until then they show market judgments only. FlipScore never guesses a cost.
      </p>
      <ul className="divide-y divide-line">
        {groups.map((g) => <NeedsCostRow key={g[0]!.listing.item.itemId} rows={g} />)}
      </ul>
    </details>
  );
}

function NeedsCostRow({ rows }: { rows: ListingRow[] }) {
  const l = rows[0]!.listing;
  const [cost, setCost] = useState<number | null>(null);
  const [ship, setShip] = useState<number | null>(0);
  const [date, setDate] = useState(toLocalInput(l.postedAt ?? new Date().toISOString()));
  const save = useMutation((r) => r.setListingCost({ keys: rows.map((x) => x.key), unitCost: cost!, inboundShipping: ship ?? 0, purchaseDate: new Date(date).toISOString() }));
  return (
    <li className="flex flex-wrap items-end gap-x-3 gap-y-2 px-3 py-2 text-[12px]">
      <div className="min-w-0 flex-1 basis-[260px]">
        <div className="truncate"><span className="font-semibold">{l.item.artist}</span> — {l.item.title}</div>
        <div className="text-[11px] text-muted">
          {rows.length} listing{rows.length === 1 ? '' : 's'} · {rows.map((r) => `${r.listing.condition ? GRADE_LABEL[r.listing.condition] : '?'} $${r.listing.price.value.toFixed(2)}`).join(', ')}
        </div>
      </div>
      <Field label="Paid per copy ($)" className="w-32"><NumberInput value={cost} onChange={setCost} min={0} ariaLabel="paid per copy" /></Field>
      <Field label={`Inbound ship${rows.length > 1 ? ' (total)' : ''}`} className="w-32"><NumberInput value={ship} onChange={setShip} min={0} ariaLabel="inbound shipping" /></Field>
      <Field label="Bought" className="w-48"><TextInput type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Button disabled={cost === null || save.busy} onClick={() => void save.run()}>{save.busy ? 'Saving…' : `Save as a lot of ${rows.length}`}</Button>
      <FormError error={save.error} />
    </li>
  );
}

// ---------------------------------------------------------------------------
// The drawer: one listing's judgment, evidence, fees, and "Suggest reprice"
// ---------------------------------------------------------------------------

function ListingDrawer({ listingKey }: { listingKey: string }) {
  const detail = useQuery((r) => r.getListing(listingKey), [listingKey]);
  const close = () => (window.location.hash = '#/listings');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="fixed inset-0 z-30 flex justify-end" role="dialog" aria-modal="true" aria-label="Listing">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/40" onClick={close} />
      <div className="relative h-full w-full max-w-[760px] overflow-y-auto border-l border-line bg-bg shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-bg/95 px-4 py-2 backdrop-blur">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">Listing</span>
          <Button kind="ghost" onClick={close}>close ✕</Button>
        </div>
        {detail.status === 'loading' && <Loading />}
        {detail.status === 'error' && <ErrorBox error={detail.error} />}
        {detail.status === 'ready' && (detail.data ? <DrawerBody d={detail.data} /> : <p className="p-4 text-muted">That listing isn't here.</p>)}
      </div>
    </div>
  );
}

function DrawerBody({ d }: { d: ListingDetail }) {
  const repo = useRepository();
  const { row } = d;
  const l = row.listing;
  const j = row.judgment;
  const a = DEFAULT_COST_ASSUMPTIONS;
  const cost = row.costBasis;
  const refusal = editRefusal(l.status, l.statusLabel);
  const [price, setPrice] = useState<number | null>(j?.recommendedPrice ?? null);
  const [queued, setQueued] = useState<string | null>(null);
  const suggest = useMutation((r) => r.proposeReprice(row.key, price));
  const est = j?.signals?.estimates?.find((e) => e.grade === l.condition)?.price ?? null;
  const rec = j?.recommendedPrice ?? null;
  const flagged = d.feeChecks.filter((f) => f.agrees === false);

  return (
    <div className="space-y-4 p-4 text-[13px]">
      <div>
        <h2 className="text-base font-semibold">{l.item.artist} — {l.item.title}</h2>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-2">
          <span>{l.item.format}</span>
          <ListingStatusTag status={l.status} label={l.statusLabel} />
          <GradeTag media={l.condition} sleeve={l.sleeveCondition} />
          <span className="num">listed at <Money value={l.price.value} /> {l.price.currency !== 'USD' && l.price.currency}</span>
          {l.url && <a className="underline decoration-dotted hover:text-ink" href={l.url} target="_blank" rel="noreferrer noopener">on Discogs ↗</a>}
        </div>
        <div className="mt-1 text-[12px]">
          {row.lotId ? (
            <span className="text-ink-2">Inventory lot <a className="underline decoration-dotted" href="#/inventory">{row.lotId}</a> ({row.matchReason}) · cost <Money value={cost!} /> per copy</span>
          ) : (
            <span className="text-warn">No cost basis: market judgment only, no net profit. Enter the cost under Needs cost.</span>
          )}
        </div>
      </div>

      {!j ? (
        <Panel title="Judgment"><p className="p-3 text-muted">{row.judgmentNote ?? (l.status === 'for-sale' ? 'Not judged yet.' : 'Only For Sale, Draft and Expired listings are judged.')}</p></Panel>
      ) : (
        <>
          <Panel title={`Judgment · ${fmtDateTime(j.judgedAt)}`} right={<VerdictChip verdict={j.verdict} />}>
            <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-4">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-muted">Recommended</div>
                {j.recommendedLow !== null && j.recommendedHigh !== null && j.confidence ? (
                  <PredictedRange low={j.recommendedLow} high={j.recommendedHigh} confidence={j.confidence} />
                ) : <span className="text-muted">no range</span>}
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-muted">Would set</div>
                {rec !== null ? <Money value={rec} /> : <span className="text-muted">—</span>}
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-muted">Net now → at rec.</div>
                {j.netAtCurrent !== null ? (
                  <span className="num"><Money value={j.netAtCurrent} signed tone />{j.netAtRecommended !== null && <> → <Money value={j.netAtRecommended} signed tone /></>}</span>
                ) : <span className="text-[12px] text-muted">needs cost</span>}
              </div>
              <div>
                <div className="text-[11px] uppercase tracking-wider text-muted">Days listed</div>
                {j.listingStatus === 'for-sale'
                  ? <><span className="num">{j.daysListed ?? '—'}</span><span className="text-[11px] text-muted"> / stale at {j.staleAfterDays}</span></>
                  : <span className="text-[12px] text-muted">not live ({l.statusLabel})</span>}
              </div>
            </div>
            <ul className="space-y-1 border-t border-line px-3 py-2 text-[12px]">
              {j.reasons.map((r, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-[74px] shrink-0 text-[10px] uppercase tracking-wide text-muted">{SIGNAL_LABEL[r.signal]}</span>
                  <span className="text-ink-2">{r.text}</span>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Evidence">
            <div className="p-3">
              <ListingEvidenceChart
                e={{
                  price: l.price.value,
                  grade: l.condition ? GRADE_LABEL[l.condition] : null,
                  recommendedLow: j.recommendedLow, recommendedHigh: j.recommendedHigh, recommendedPrice: rec, confidence: j.confidence,
                  estimate: est,
                  otherEstimates: (j.signals?.estimates ?? []).filter((e) => e.grade !== l.condition).map((e) => ({ label: GRADE_LABEL[e.grade], price: e.price })),
                  lowest: j.signals?.lowestListed ? { price: j.signals.lowestListed.price, conditionKnown: j.signals.lowestListed.condition !== null } : null,
                  ownSales: d.ownSales.map((s) => ({ price: s.price.value, date: s.soldAt, label: s.condition ? GRADE_LABEL[s.condition] : '' })),
                  breakEven: cost !== null ? breakEvenPrice({ cost, shipping: a.outboundPostage, supplies: a.supplies, platform: 'discogs' }) : null,
                }}
              />
            </div>
          </Panel>

          <Panel title="Fees: at your price vs. recommended">
            <div className="p-3">
              <FeeWaterfall
                lowCase={waterfallCase(l.price.value, cost ?? 0, 'discogs')}
                highCase={waterfallCase(rec ?? l.price.value, cost ?? 0, 'discogs')}
                confidence={j.confidence ?? 'low'}
                columns={['At your price', rec !== null ? 'At recommended' : 'At your price']}
                startLabel="Sale price"
                hideCost={cost === null}
                costNote="from the inventory lot"
                footnote={<>As everywhere in FlipScore: you pay postage and supplies, and shipping the buyer pays isn't counted as income.{cost === null ? ' No cost basis yet, so it stops at net proceeds.' : ''}</>}
              />
              <ul className="mt-2 space-y-0.5 text-[11px]">
                {d.feeChecks.map((f) => (
                  <li key={f.price} className={f.agrees === false ? 'text-warn' : 'text-muted'}>
                    {f.agrees === false ? '⚠ ' : f.agrees ? '✓ ' : ''}At <Money value={f.price} />: {f.note}
                  </li>
                ))}
              </ul>
              {flagged.length > 0 && <p className="mt-1 text-[11px] text-warn">Discogs' own fee figure and FlipScore's fee schedule disagree. Net figures use the schedule until you update it.</p>}
            </div>
          </Panel>
        </>
      )}

      <Panel title="Suggest a reprice">
        <div className="space-y-2 p-3">
          {refusal ? (
            <p className="text-[12px] text-warn">{refusal}</p>
          ) : row.pendingProposalId && !queued ? (
            <p className="text-[12px] text-ink-2">A change for this listing is waiting in <a className="underline" href="#/review">Review</a>. Suggesting again replaces it.</p>
          ) : null}
          {!refusal && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="New price ($)" className="w-36"><NumberInput value={price} onChange={setPrice} min={0} ariaLabel="new price" /></Field>
              <Button
                kind="primary"
                disabled={price === null || price === l.price.value || suggest.busy}
                onClick={async () => {
                  const p = await suggest.run();
                  if (p) setQueued(p.id);
                }}
              >
                Suggest reprice
              </Button>
              <span className="text-[11px] text-muted">Goes to the Review queue. Nothing changes on Discogs until you approve it{repo.isMock ? ' (and never, in the demo)' : ''}.</span>
            </div>
          )}
          <FormError error={suggest.error} />
          {queued && <p className="text-[12px] text-pos">Queued. Review and approve it in <a className="underline" href="#/review">Review</a>.</p>}
        </div>
      </Panel>

      {d.history.length > 0 && (
        <Panel title={`Judgment log (${d.history.length})`}>
          <table className="grid-table">
            <thead><tr><th className="text-left">Judged</th><th className="text-right">Price</th><th className="text-left">Verdict</th><th className="text-right">Range</th><th className="text-left">What happened</th></tr></thead>
            <tbody>
              {d.history.map((h) => (
                <tr key={h.id}>
                  <td className="num !text-left text-ink-2">{isoDay(h.judgedAt)}</td>
                  <td className="text-right"><Money value={h.price.value} /></td>
                  <td><VerdictChip verdict={h.verdict} /></td>
                  <td className="num text-right text-ink-2">{h.recommendedLow !== null ? `${h.recommendedLow}–${h.recommendedHigh}` : '—'}</td>
                  <td className="text-[12px] text-ink-2">
                    {h.outcome ? `${h.outcome.kind}${h.outcome.price !== null ? ` at $${h.outcome.price.toFixed(2)}` : ''} after ${h.outcome.daysAfterJudgment}d${h.outcome.via === 'flipscore' ? ' (approved here)' : ''}` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-3 py-1.5 text-[11px] text-muted">Judgments are logged once and never edited. What happened next is appended, for the Track record.</p>
        </Panel>
      )}
      {d.ownSales.length > 0 && (
        <p className="text-[11px] text-muted">Your sales of this release: {d.ownSales.map((s) => `$${s.price.value.toFixed(2)} on ${isoDay(s.soldAt)}`).join(', ')} ({intFmt(d.ownSales.length)} from Discogs orders).</p>
      )}
    </div>
  );
}


import { Fragment, useMemo, useState } from 'react';
import { useMutation, useQuery, useRepository, type AsyncState } from '../data/RepositoryContext';
import { lotMetrics, STALE_DAYS, type LotMetrics } from '../lib/derive';
import { netProceeds, roundCents } from '../lib/economics';
import { DEFAULT_COST_ASSUMPTIONS } from '../lib/assumptions';
import { fmtShortDate, intFmt, isoDay } from '../lib/format';
import type { Confidence, InventoryLot, ListingRow, MediaGrade, Platform, Release, SleeveGrade, Valuation } from '../types';
import { DiscogsLinker } from '../components/DiscogsLinker';
import { GradeTag, ListingStatusTag, VerdictChip } from '../components/listings';
import { GRADE_LABEL, MEDIA_GRADES, SLEEVE_GRADES } from '../lib/grades';
import { listingHref } from './ListingsScreen';
import {
  Button, Chip, ErrorBox, Field, FilterGroup, FormError, Loading, LotStatusBadge, Money, NumberInput, Panel,
  PlatformTag, PredictedRange, RangeStrip, Select, SortTh, Stat, TextInput, toLocalInput, useSort,
} from '../components/ui';

interface Row {
  lot: InventoryLot;
  valuation: Valuation | undefined;
  m: LotMetrics;
}

const CONF_ORDER: Confidence[] = ['low', 'medium', 'high'];
const PLATFORM_OPTIONS = [{ value: 'discogs' as const, label: 'Discogs' }, { value: 'ebay' as const, label: 'eBay' }];

export function InventoryScreen() {
  const lots = useQuery((r) => r.listInventory(), []);
  const vals = useQuery((r) => r.listValuations(), []);
  // Listings load alongside; the table doesn't wait for them.
  const listings = useQuery((r) => r.listListings(), []);
  const both: AsyncState<[readonly InventoryLot[], Readonly<Record<string, Valuation>>]> =
    lots.status === 'error' ? lots : vals.status === 'error' ? vals
      : lots.status === 'ready' && vals.status === 'ready' ? { status: 'ready', data: [lots.data, vals.data] }
        : { status: 'loading' };
  if (both.status === 'loading') return <Loading />;
  if (both.status === 'error') return <ErrorBox error={both.error} />;
  return <InventoryTable lots={both.data[0]} valuations={both.data[1]} listings={listings.status === 'ready' ? listings.data : []} />;
}

/** Listings that still represent a copy for sale (or about to be). */
const isLive = (r: ListingRow) => r.listing.status === 'for-sale' || r.listing.status === 'draft' || r.listing.status === 'expired';

function InventoryTable({ lots, valuations, listings }: {
  lots: readonly InventoryLot[];
  valuations: Readonly<Record<string, Valuation>>;
  listings: readonly ListingRow[];
}) {
  const byLot = useMemo(() => {
    const m = new Map<string, ListingRow[]>();
    for (const r of listings) if (r.lotId && isLive(r)) m.set(r.lotId, [...(m.get(r.lotId) ?? []), r]);
    return m;
  }, [listings]);
  const asOf = useRepository().asOf();
  const [showSold, setShowSold] = useState(false);
  const [staleOnly, setStaleOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const all = useMemo<Row[]>(
    () => lots.map((lot) => ({ lot, valuation: valuations[lot.id], m: lotMetrics(lot, valuations[lot.id], asOf) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lots, valuations],
  );
  const held = all.filter((r) => r.m.remaining > 0);
  const rows = useMemo(
    () => all.filter((r) => (showSold || r.m.remaining > 0) && (!staleOnly || r.m.stale)),
    [all, showSold, staleOnly],
  );

  const { sorted, sort, toggle } = useSort(
    rows,
    {
      release: (r) => `${r.lot.release.artist} ${r.lot.release.title}`,
      qty: (r) => r.m.remaining,
      cost: (r) => r.lot.unitCost,
      days: (r) => r.m.daysHeld,
      value: (r) => r.valuation?.low ?? 0,
      net: (r) => r.m.unrealizedLow ?? Number.NEGATIVE_INFINITY,
      realized: (r) => r.m.realizedNet,
    },
    { key: 'days', dir: 'desc' },
  );

  const valued = held.filter((r) => r.valuation);
  const weakest = CONF_ORDER.find((c) => valued.some((r) => r.valuation!.confidence === c)) ?? 'low';
  const sum = (xs: number[]) => roundCents(xs.reduce((a, b) => a + b, 0));
  const copiesHeld = held.reduce((n, r) => n + r.m.remaining, 0);
  const stale = held.filter((r) => r.m.stale);
  const coverageNote =
    held.length === 0
      ? 'nothing held'
      : valued.length === held.length
        ? 'copies × per-copy range, at the weakest confidence'
        : valued.length === 0
          ? 'Link lots to their exact Discogs release (and set DISCOGS_TOKEN) for live values.'
          : `${valued.length} of ${held.length} lots valued · at the weakest confidence`;
  const domain = Math.min(400, Math.max(20, ...rows.flatMap((r) => [Math.abs(r.m.unrealizedLow ?? 0), Math.abs(r.m.unrealizedHigh ?? 0)])));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-6">
        <h1 className="text-base font-semibold">Inventory</h1>
        <span className="text-ink-2">
          <span className="num">{copiesHeld}</span> copies held in <span className="num">{held.length}</span> lots ·{' '}
          <span className="num">{all.length - held.length}</span> lots sold out
        </span>
        <span className="ml-auto">{!adding && <Button kind="primary" onClick={() => setAdding(true)}>+ Add lot</Button>}</span>
      </div>

      {adding && <AddLot onClose={() => setAdding(false)} />}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <Stat label="Capital tied up" sub="cost of copies still held"><Money value={sum(held.map((r) => r.m.remainingCost))} /></Stat>
        <Stat label="Est. value if sold today" sub={coverageNote}>
          {valued.length ? (
            <PredictedRange
              low={sum(valued.map((r) => r.valuation!.low * r.m.remaining))}
              high={sum(valued.map((r) => r.valuation!.high * r.m.remaining))}
              confidence={weakest}
            />
          ) : (
            <span className="text-sm text-muted">no estimates yet</span>
          )}
        </Stat>
        <Stat label="Unrealized net (after fees)" sub={valued.length ? `valued lots only, at each end of every range` : 'needs estimates'}>
          {valued.length ? (
            <PredictedRange
              low={sum(valued.map((r) => r.m.unrealizedLow ?? 0))}
              high={sum(valued.map((r) => r.m.unrealizedHigh ?? 0))}
              confidence={weakest}
              signed
              tone
            />
          ) : (
            <span className="text-sm text-muted">n/a</span>
          )}
        </Stat>
        <Stat label={`Held > ${STALE_DAYS} days`} sub={<>capital <Money value={sum(stale.map((r) => r.m.remainingCost))} /> sitting</>}>
          <span className={`num ${stale.length ? 'text-warn' : ''}`}>
            {stale.length ? `⚑ ${stale.reduce((n, r) => n + r.m.remaining, 0)} copies` : '0'}
          </span>
        </Stat>
        <Stat label="Realized net" sub={`${all.reduce((n, r) => n + r.m.sold, 0)} copies sold, after fees`}>
          <Money value={sum(all.map((r) => r.m.realizedNet))} signed tone />
        </Stat>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <FilterGroup label="Show">
          <Chip active={staleOnly} onClick={() => setStaleOnly((v) => !v)}>⚑ held &gt; {STALE_DAYS}d only</Chip>
          <Chip active={showSold} onClick={() => setShowSold((v) => !v)}>include sold-out lots</Chip>
        </FilterGroup>
        <span className="min-w-0 text-[11px] text-muted md:ml-auto">
          Each copy is assumed to ship as its own order. Click a row to record a sale. Sorting by unrealized uses the low end.
        </span>
      </div>

      <div className="overflow-x-auto rounded-md border border-line bg-panel">
        <table className="grid-table min-w-[1120px]">
          <thead>
            <tr>
              <SortTh k="release" sort={sort} onSort={toggle} defaultDir="asc">Release</SortTh>
              <SortTh k="qty" sort={sort} onSort={toggle} align="right">Left / qty</SortTh>
              <th className="text-left">Status</th>
              <SortTh k="cost" sort={sort} onSort={toggle} align="right">Cost / copy</SortTh>
              <SortTh k="days" sort={sort} onSort={toggle} align="right">Days held</SortTh>
              <SortTh k="value" sort={sort} onSort={toggle} align="right">Value / copy now</SortTh>
              <SortTh k="net" sort={sort} onSort={toggle} align="right">Unrealized (copies left)</SortTh>
              <SortTh k="realized" sort={sort} onSort={toggle} align="right">Realized</SortTh>
              <th className="text-left">Listing</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ lot, valuation, m }) => {
              const r = lot.release;
              const isOpen = open === lot.id;
              return (
                <Fragment key={lot.id}>
                  <tr className={`cursor-pointer ${m.remaining === 0 ? 'opacity-70' : ''}`} onClick={() => setOpen(isOpen ? null : lot.id)} aria-expanded={isOpen}>
                    <td className={`max-w-[300px] border-l-2 ${m.stale ? 'border-l-warn' : 'border-l-transparent'}`}>
                      <div className="truncate">
                        <span className="mr-1 text-muted">{isOpen ? '▾' : '▸'}</span>
                        <span className="font-semibold">{r.artist}</span> <span className="text-muted">—</span> {r.title}
                      </div>
                      <div className="truncate pl-3 text-[11px] text-muted">
                        {r.variant || 'variant ?'} · {r.pressingSize ? `/${intFmt(r.pressingSize)}` : 'run ?'} · bought {fmtShortDate(lot.purchaseDate)} · <PlatformTag platform={lot.platform} />
                      </div>
                    </td>
                    <td className="text-right">
                      <span className="num">
                        <span className={m.remaining ? 'text-ink' : 'text-muted'}>{m.remaining}</span>
                        <span className="text-muted"> / {lot.quantity}</span>
                      </span>
                      {lot.quantity > 1 && (
                        <svg width={44} height={4} className="ml-auto mt-1 block" aria-hidden>
                          <rect width={44} height={4} rx={1} fill="var(--mid)" />
                          <rect width={(m.sold / lot.quantity) * 44} height={4} rx={1} fill="var(--text-2)" />
                        </svg>
                      )}
                    </td>
                    <td><LotStatusBadge status={m.status === 'unlisted' && byLot.get(lot.id)?.length ? 'listed' : m.status} /></td>
                    <td className="text-right"><Money value={lot.unitCost} /></td>
                    <td className="text-right">
                      {m.stale ? (
                        <span className="num text-warn" title={`copies held more than ${STALE_DAYS} days`}>⚑ {m.daysHeld}d <span className="sr-only">stale</span></span>
                      ) : (
                        <span className="num text-ink-2">{m.daysHeld}d</span>
                      )}
                    </td>
                    <td className="text-right">
                      {m.remaining === 0 ? (
                        <span className="text-[11px] text-muted">avg sold <Money value={m.avgSalePrice ?? 0} /></span>
                      ) : valuation ? (
                        <span title={valuation.basis}><PredictedRange low={valuation.low} high={valuation.high} confidence={valuation.confidence} /></span>
                      ) : (
                        <span className="text-[11px] text-muted" title="Link the lot's exact Discogs release for live values">no estimate</span>
                      )}
                    </td>
                    <td className="text-right">
                      {m.unrealizedLow !== null && valuation ? (
                        <span className="inline-flex items-center gap-3">
                          <PredictedRange low={m.unrealizedLow} high={m.unrealizedHigh!} confidence={valuation.confidence} signed tone showConfidence={false} />
                          <RangeStrip low={m.unrealizedLow} high={m.unrealizedHigh!} domain={domain} width={72} />
                        </span>
                      ) : (
                        <span className="text-muted">n/a</span>
                      )}
                    </td>
                    <td className="text-right">{m.sold ? <Money value={m.realizedNet} signed tone /> : <span className="text-muted">n/a</span>}</td>
                    <td onClick={(e) => byLot.get(lot.id)?.length && e.stopPropagation()}>
                      <LotListingCell rows={byLot.get(lot.id) ?? []} listedPrice={lot.listedPrice} />
                    </td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={9} className="bg-panel-2 p-0">
                        <LotDetail lot={lot} m={m} listings={byLot.get(lot.id) ?? []} onDeleted={() => setOpen(null)} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={9} className="py-8 text-center text-muted">
                  {lots.length ? 'Nothing matches.' : 'No inventory yet. Add a lot, or log a purchase from a drop.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One lot: its sales, record a sale, edit, delete
// ---------------------------------------------------------------------------

function LotListingCell({ rows, listedPrice }: { rows: readonly ListingRow[]; listedPrice: number | null }) {
  if (rows.length === 0) {
    return listedPrice !== null
      ? <span className="text-[11px] text-ink-2" title="Price entered by hand; no imported listing matched this lot">manual <Money value={listedPrice} /></span>
      : <span className="text-[11px] text-muted">not listed</span>;
  }
  const r = rows[0]!;
  return (
    <a href={listingHref(r.key)} className="inline-flex flex-wrap items-center gap-1.5 hover:underline" title="Open its judgment">
      <span className="rounded-sm border border-line px-1 text-[10px] uppercase tracking-wide text-ink-2">DCG</span>
      <ListingStatusTag status={r.listing.status} label={r.listing.statusLabel} />
      <Money value={r.listing.price.value} />
      {r.judgment && <VerdictChip verdict={r.judgment.verdict} />}
      {rows.length > 1 && <span className="text-[11px] text-muted">+{rows.length - 1} more</span>}
    </a>
  );
}

function LotDetail({ lot, m, listings, onDeleted }: { lot: InventoryLot; m: LotMetrics; listings: readonly ListingRow[]; onDeleted: () => void }) {
  const a = DEFAULT_COST_ASSUMPTIONS;
  const [qty, setQty] = useState<number | null>(Math.min(1, m.remaining) || null);
  const [price, setPrice] = useState<number | null>(lot.listedPrice);
  const [shipCharged, setShipCharged] = useState<number | null>(0);
  const [platform, setPlatform] = useState<Platform>(lot.platform);
  const [date, setDate] = useState(toLocalInput(new Date().toISOString()));
  const [listed, setListed] = useState<number | null>(lot.listedPrice);
  const sell = useMutation((r) =>
    r.recordSale(lot.id, { quantity: Math.round(qty!), unitPrice: price!, shippingChargedPerUnit: shipCharged ?? 0, platform, date: new Date(date).toISOString() }),
  );
  const update = useMutation((r) => r.updateLot(lot.id, { listedPrice: listed }));
  const removeSale = useMutation((r, saleId: string) => r.deleteSale(lot.id, saleId));
  const removeLot = useMutation((r) => r.deleteLot(lot.id));

  const perCopyNet = (unitPrice: number, ship: number, pf: Platform) =>
    roundCents(netProceeds({ salePrice: unitPrice, shippingCharged: ship, shipping: a.outboundPostage, supplies: a.supplies, platform: pf }) - lot.unitCost);
  const preview = price !== null ? perCopyNet(price, shipCharged ?? 0, platform) : null;

  return (
    <div className="grid grid-cols-1 gap-4 p-3 lg:grid-cols-2">
      <div className="space-y-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">Sales ({m.sold} of {lot.quantity} sold)</h3>
        {lot.sales.length === 0 ? (
          <p className="text-[12px] text-muted">None yet.</p>
        ) : (
          <table className="grid-table">
            <thead>
              <tr>
                <th className="text-left">Date</th>
                <th className="text-right">Qty</th>
                <th className="text-right">Price / copy</th>
                <th className="text-left">Platform</th>
                <th className="text-right">Net / copy</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lot.sales.map((s) => (
                <tr key={s.id}>
                  <td className="num text-left text-ink-2">{isoDay(s.date)}</td>
                  <td className="num">{s.quantity}</td>
                  <td className="text-right"><Money value={s.unitPrice} /></td>
                  <td><PlatformTag platform={s.platform} /></td>
                  <td className="text-right"><Money value={perCopyNet(s.unitPrice, s.shippingChargedPerUnit, s.platform)} signed tone /></td>
                  <td className="text-right">
                    <Button kind="ghost" onClick={() => void removeSale.run(s.id)} disabled={removeSale.busy} title="Delete this sale (a mistake)">✕</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <FormError error={removeSale.error} />
        <div className="flex flex-wrap items-end gap-2 border-t border-line pt-2">
          <Field label="Listed at ($ / copy)" className="w-40"><NumberInput value={listed} onChange={setListed} min={0} /></Field>
          <Button onClick={() => void update.run()} disabled={update.busy || listed === lot.listedPrice}>Save</Button>
          <span className="ml-auto" />
          <Button
            kind="danger"
            disabled={removeLot.busy}
            onClick={async () => {
              if (!window.confirm(`Delete this lot of ${lot.quantity} (${lot.release.artist} — ${lot.release.title}) and its sales history? This can't be undone.`)) return;
              await removeLot.run();
              onDeleted();
            }}
          >
            Delete lot
          </Button>
        </div>
        <FormError error={update.error ?? removeLot.error} />
        <LotListings lot={lot} remaining={m.remaining} listings={listings} />
      </div>

      <div className="space-y-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">Record a sale</h3>
        {m.remaining === 0 ? (
          <p className="text-[12px] text-muted">Every copy in this lot is sold.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Field label={`Copies (max ${m.remaining})`}><NumberInput value={qty} onChange={setQty} min={1} step="1" /></Field>
              <Field label="Price / copy ($)"><NumberInput value={price} onChange={setPrice} min={0} /></Field>
              <Field label="Buyer paid ship / copy"><NumberInput value={shipCharged} onChange={setShipCharged} min={0} /></Field>
              <Field label="Platform"><Select<Platform> value={platform} onChange={setPlatform} options={PLATFORM_OPTIONS} /></Field>
              <Field label="Sold on" className="sm:col-span-2"><TextInput type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            </div>
            {preview !== null && qty ? (
              <p className="text-[12px] text-ink-2">
                Net after fees, postage and cost: <Money value={preview} signed tone /> per copy · <Money value={roundCents(preview * qty)} signed tone /> for {qty}
              </p>
            ) : null}
            {qty !== null && qty > m.remaining && <p className="text-[12px] text-warn">Only {m.remaining} left in this lot.</p>}
            <FormError error={sell.error} />
            <Button
              kind="primary"
              disabled={!qty || qty < 1 || qty > m.remaining || price === null || sell.busy}
              onClick={() => void sell.run()}
            >
              {sell.busy ? 'Saving…' : `Record sale of ${qty ?? 0}`}
            </Button>
            {lot.dropId && lot.sales.length === 0 && (
              <p className="text-[11px] text-muted">The first sale also records the outcome of this drop's flip score in the track record.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add a lot that didn't come through a drop (or predates the tool)
// ---------------------------------------------------------------------------

function AddLot({ onClose }: { onClose: () => void }) {
  const repo = useRepository();
  const [release, setRelease] = useState<Release>({
    artist: '', title: '', label: '', variant: '', pressingSize: null,
    releaseDate: new Date().toISOString().slice(0, 10), discogsReleaseId: null, discogsMasterId: null,
  });
  const [quantity, setQuantity] = useState<number | null>(1);
  const [unitCost, setUnitCost] = useState<number | null>(null);
  const [date, setDate] = useState(toLocalInput(new Date().toISOString()));
  const [platform, setPlatform] = useState<Platform>('discogs');
  const [listed, setListed] = useState<number | null>(null);
  const add = useMutation((r) =>
    r.addLot({ release, quantity: Math.round(quantity!), unitCost: unitCost!, purchaseDate: new Date(date).toISOString(), platform, listedPrice: listed, dropId: null }),
  );
  const setRel = <K extends keyof Release>(k: K, v: Release[K]) => setRelease((x) => ({ ...x, [k]: v }));
  const ready = release.artist && release.title && quantity && quantity >= 1 && unitCost !== null;

  return (
    <Panel title="Add a lot" right={<Button kind="ghost" onClick={onClose}>close ✕</Button>}>
      <div className="space-y-3 p-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Field label="Artist"><TextInput value={release.artist} onChange={(e) => setRel('artist', e.target.value)} /></Field>
          <Field label="Title"><TextInput value={release.title} onChange={(e) => setRel('title', e.target.value)} /></Field>
          <Field label="Variant"><TextInput value={release.variant} onChange={(e) => setRel('variant', e.target.value)} /></Field>
          <Field label="Label"><TextInput value={release.label} onChange={(e) => setRel('label', e.target.value)} /></Field>
          <Field label="Pressing size"><NumberInput value={release.pressingSize} onChange={(v) => setRel('pressingSize', v === null ? null : Math.round(v))} min={1} step="1" /></Field>
          <Field label="Quantity"><NumberInput value={quantity} onChange={setQuantity} min={1} step="1" /></Field>
          <Field label="Cost per copy ($)" hint="incl. tax & shipping share"><NumberInput value={unitCost} onChange={setUnitCost} min={0} /></Field>
          <Field label="Purchased"><TextInput type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Will sell on"><Select<Platform> value={platform} onChange={setPlatform} options={PLATFORM_OPTIONS} /></Field>
          <Field label="Listed at ($ / copy)" hint="blank = not listed"><NumberInput value={listed} onChange={setListed} min={0} /></Field>
        </div>
        {!repo.isMock && (
          <Field label="Exact Discogs release (for live valuations)">
            <DiscogsLinker
              initialQuery={`${release.artist} ${release.title}`.trim()}
              current={{ masterId: release.discogsMasterId, releaseId: release.discogsReleaseId }}
              onLink={(l) => setRelease((x) => ({ ...x, discogsMasterId: l.masterId, discogsReleaseId: l.releaseId }))}
            />
          </Field>
        )}
        <FormError error={add.error} />
        <div className="flex gap-2">
          <Button kind="primary" disabled={!ready || add.busy} onClick={async () => { if (await add.run()) onClose(); }}>
            {add.busy ? 'Saving…' : `Add lot of ${quantity ?? 0}`}
          </Button>
          <Button kind="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// A lot's marketplace listings, and creating one (through Review)
// ---------------------------------------------------------------------------

function LotListings({ lot, remaining, listings }: { lot: InventoryLot; remaining: number; listings: readonly ListingRow[] }) {
  const [creating, setCreating] = useState(false);
  const pendingCreates = useQuery((r) => r.listProposals(), []);
  const queued = pendingCreates.status === 'ready' ? pendingCreates.data.filter((p) => p.status === 'pending' && p.kind === 'create' && p.lotId === lot.id).length : 0;
  const unlisted = remaining - listings.length - queued;
  return (
    <div className="space-y-2 border-t border-line pt-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-2">Discogs listings</h3>
      {listings.length === 0 ? (
        <p className="text-[12px] text-muted">None matched to this lot.</p>
      ) : (
        <ul className="space-y-1 text-[12px]">
          {listings.map((r) => (
            <li key={r.key}>
              <a className="inline-flex flex-wrap items-center gap-2 hover:underline" href={listingHref(r.key)}>
                <ListingStatusTag status={r.listing.status} label={r.listing.statusLabel} />
                <GradeTag media={r.listing.condition} sleeve={r.listing.sleeveCondition} />
                <Money value={r.listing.price.value} />
                {r.judgment ? <VerdictChip verdict={r.judgment.verdict} /> : <span className="text-muted">not judged</span>}
                <span className="text-muted">judgment →</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {queued > 0 && <p className="text-[12px] text-pos">{queued} new listing{queued === 1 ? '' : 's'} waiting in <a className="underline" href="#/review">Review</a>.</p>}
      {unlisted > 0 && lot.platform === 'discogs' && !creating && (
        <Button onClick={() => setCreating(true)}>+ Create Discogs listing ({unlisted} cop{unlisted === 1 ? 'y' : 'ies'} unlisted)</Button>
      )}
      {creating && <CreateListing lot={lot} onClose={() => setCreating(false)} />}
    </div>
  );
}

const MEDIA_OPTIONS = MEDIA_GRADES.map((g) => ({ value: g, label: GRADE_LABEL[g] }));
const SLEEVE_OPTIONS = [{ value: '' as const, label: '—' }, ...SLEEVE_GRADES.map((g) => ({ value: g, label: GRADE_LABEL[g] }))];

function CreateListing({ lot, onClose }: { lot: InventoryLot; onClose: () => void }) {
  // Bought at a drop = sealed, which Discogs sellers grade Mint. You can change it.
  const [condition, setCondition] = useState<MediaGrade>(lot.dropId ? 'M' : 'NM');
  const [sleeve, setSleeve] = useState<SleeveGrade | ''>(lot.dropId ? 'M' : 'NM');
  const [price, setPrice] = useState<number | null>(null);
  const [comments, setComments] = useState(lot.dropId ? 'Sealed.' : '');
  const [offers, setOffers] = useState(false);
  const [publish, setPublish] = useState(false);
  const [done, setDone] = useState(false);
  const itemId = lot.release.discogsReleaseId ? String(lot.release.discogsReleaseId) : null;
  const preview = useQuery((r) => (itemId ? r.previewDraft(lot.id, condition) : Promise.resolve(null)), [lot.id, condition, itemId]);
  const p = preview.status === 'ready' ? preview.data : null;
  // Prefill the price from the judgment, until you type your own.
  const [touched, setTouched] = useState(false);
  const shownPrice = touched ? price : (p?.recommendedPrice ?? price);
  const propose = useMutation((r) => r.proposeListing({
    marketplace: 'discogs', lotId: lot.id, itemId: itemId!, condition, sleeveCondition: sleeve || null, price: shownPrice!, currency: 'USD',
    comments, allowOffers: offers, status: publish ? 'for-sale' : 'draft',
  }));

  if (!itemId) {
    return <p className="text-[12px] text-warn">Link this lot to its exact Discogs release first (the release id is what the listing is for).</p>;
  }
  if (done) {
    return <p className="text-[12px] text-pos">Queued. Approve it in <a className="underline" href="#/review">Review</a>. <Button kind="ghost" onClick={onClose}>close</Button></p>;
  }
  return (
    <div className="space-y-2 rounded-sm border border-line p-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Field label="Media"><Select<MediaGrade> value={condition} onChange={setCondition} options={MEDIA_OPTIONS} ariaLabel="media condition" /></Field>
        <Field label="Sleeve"><Select<SleeveGrade | ''> value={sleeve} onChange={setSleeve} options={SLEEVE_OPTIONS} ariaLabel="sleeve condition" /></Field>
        <Field label="Price ($)"><NumberInput value={shownPrice} onChange={(v) => { setTouched(true); setPrice(v); }} min={0} ariaLabel="price" /></Field>
        <Field label="Comments" className="col-span-2 sm:col-span-3"><TextInput value={comments} onChange={(e) => setComments(e.target.value)} maxLength={2000} /></Field>
      </div>
      <div className="text-[12px] text-ink-2">
        {preview.status === 'loading' && <span className="text-muted">Checking the market…</span>}
        {preview.status === 'error' && <span className="text-warn">{preview.error.message}</span>}
        {p && (p.recommendedLow !== null && p.recommendedHigh !== null && p.confidence ? (
          <span>Recommended for {GRADE_LABEL[condition]}: <PredictedRange low={p.recommendedLow} high={p.recommendedHigh} confidence={p.confidence} /> · would set <Money value={p.recommendedPrice ?? 0} /></span>
        ) : <span className="text-muted">{p.reasons[0]?.text}</span>)}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
        <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={offers} onChange={(e) => setOffers(e.target.checked)} /> Allow offers</label>
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />
          <span className={publish ? 'text-warn' : ''}>Publish as For Sale (visible to buyers)</span>
        </label>
        <span className="text-muted">{publish ? '' : 'Unticked: it\'s created as a Draft that only you can see.'}</span>
      </div>
      <FormError error={propose.error} />
      <div className="flex gap-2">
        <Button kind="primary" disabled={!shownPrice || propose.busy} onClick={async () => { if (await propose.run()) setDone(true); }}>
          Send to Review
        </Button>
        <Button kind="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

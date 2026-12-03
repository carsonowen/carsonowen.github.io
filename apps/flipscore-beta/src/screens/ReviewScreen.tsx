import { Fragment, useState } from 'react';
import { useMutation, useQuery, useRepository } from '../data/RepositoryContext';
import { fmtDateTime, isoDay } from '../lib/format';
import { GRADE_LABEL } from '../lib/grades';
import type { ApproveResult, ListingProposal, ListingValues, MarketplaceWrite, WriteMode, WriteRequest } from '../types';
import { VerdictChip, WriteModeBanner } from '../components/listings';
import { Button, ErrorBox, FormError, Loading, Money, Panel } from '../components/ui';
import { listingHref } from './ListingsScreen';

const KIND_LABEL: Record<ListingProposal['kind'], string> = { reprice: 'Reprice', create: 'New listing', revert: 'Revert' };

export function ReviewScreen() {
  const status = useQuery((r) => r.marketplaceStatus(), []);
  const proposals = useQuery((r) => r.listProposals(), []);
  const writes = useQuery((r) => r.listWrites(), []);
  if (status.status === 'loading' || proposals.status === 'loading' || writes.status === 'loading') return <Loading />;
  if (status.status === 'error') return <ErrorBox error={status.error} />;
  if (proposals.status === 'error') return <ErrorBox error={proposals.error} />;
  if (writes.status === 'error') return <ErrorBox error={writes.error} />;
  return <Review mode={status.data.writeMode} proposals={proposals.data} writes={writes.data} />;
}

function Review({ mode, proposals, writes }: { mode: WriteMode; proposals: readonly ListingProposal[]; writes: readonly MarketplaceWrite[] }) {
  const pending = proposals.filter((p) => p.status === 'pending');
  const decided = proposals.filter((p) => p.status !== 'pending');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [results, setResults] = useState<readonly ApproveResult[] | null>(null);
  const approve = useMutation((r, ids: string[]) => r.approveProposals(ids));
  const reject = useMutation((r, id: string) => r.rejectProposal(id));
  const live = mode === 'live';
  const sel = pending.filter((p) => picked.has(p.id)).map((p) => p.id);

  const run = async (ids: string[]) => {
    if (!ids.length) return;
    if (live && !window.confirm(`Send ${ids.length} change${ids.length === 1 ? '' : 's'} to Discogs now? This edits your live listings.`)) return;
    const r = await approve.run(ids);
    if (r) {
      setResults(r);
      setPicked(new Set());
    }
  };
  const toggle = (id: string) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <h1 className="text-base font-semibold">Review</h1>
        <span className="text-ink-2"><span className="num">{pending.length}</span> waiting · nothing reaches Discogs without your approval</span>
      </div>
      <div className={`rounded-md border px-3 py-2 text-[12px] ${live ? 'border-neg/60 bg-neg-soft text-ink' : 'border-warn/50 bg-panel text-warn'}`}>
        <WriteModeBanner mode={mode} />
      </div>

      <Panel
        title={`Waiting for approval (${pending.length})`}
        right={pending.length > 0 && (
          <span className="flex flex-wrap items-center gap-2">
            <Button kind="ghost" onClick={() => setPicked(sel.length === pending.length ? new Set() : new Set(pending.map((p) => p.id)))}>
              {sel.length === pending.length ? 'Clear' : 'Select all'}
            </Button>
            <Button kind={live ? 'danger' : 'primary'} disabled={!sel.length || approve.busy} onClick={() => void run(sel)}>
              {approve.busy ? 'Working…' : `${live ? 'Approve and send' : 'Approve (dry run)'} ${sel.length || ''}`.trim()}
            </Button>
          </span>
        )}
      >
        {pending.length === 0 ? (
          <p className="p-3 text-[12px] text-muted">Nothing waiting. Suggest a reprice from a listing, or create a listing from an inventory lot.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="grid-table min-w-[980px]">
              <thead>
                <tr>
                  <th className="w-6"><span className="sr-only">Select</span></th>
                  <th className="text-left">Change</th>
                  <th className="text-left">Listing</th>
                  <th className="text-right">Price</th>
                  <th className="text-right">Net / copy</th>
                  <th className="text-left">Verdict</th>
                  <th className="text-left">Other fields</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pending.map((p) => (
                  <tr key={p.id}>
                    <td><input type="checkbox" aria-label={`Select ${p.title}`} checked={picked.has(p.id)} onChange={() => toggle(p.id)} /></td>
                    <td className="whitespace-nowrap">
                      <div className="font-semibold">{KIND_LABEL[p.kind]}</div>
                      <div className="text-[11px] text-muted">{isoDay(p.createdAt)}{p.lastDryRun ? ' · dry-run ✓' : ''}</div>
                    </td>
                    <td className="max-w-[280px]">
                      <div className="truncate">{p.listingKey ? <a className="hover:underline" href={listingHref(p.listingKey)}>{p.title}</a> : p.title}</div>
                      {p.note && <div className="truncate text-[11px] text-muted">{p.note}</div>}
                    </td>
                    <td className="text-right"><PriceDiff before={p.before?.price ?? null} after={p.after.price} /></td>
                    <td className="text-right">
                      {p.netAfter === null ? <span className="text-[11px] text-muted">needs cost</span> : (
                        <span className="num">{p.netBefore !== null && <><Money value={p.netBefore} signed tone /> → </>}<Money value={p.netAfter} signed tone /></span>
                      )}
                    </td>
                    <td>
                      {p.verdictBefore || p.verdictAfter ? (
                        <span className="inline-flex items-center gap-1">
                          {p.verdictBefore && <VerdictChip verdict={p.verdictBefore} />}
                          {p.verdictAfter && <>→ <VerdictChip verdict={p.verdictAfter} /></>}
                        </span>
                      ) : <span className="text-muted">—</span>}
                    </td>
                    <td className="text-[11px] text-ink-2"><OtherFields before={p.before} after={p.after} /></td>
                    <td className="whitespace-nowrap text-right">
                      <Button kind={live ? 'danger' : 'default'} disabled={approve.busy} onClick={() => void run([p.id])}>{live ? 'Approve' : 'Dry run'}</Button>{' '}
                      <Button kind="ghost" disabled={reject.busy} onClick={() => void reject.run(p.id)}>Reject</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="px-3 pb-2"><FormError error={approve.error ?? reject.error} /></div>
      </Panel>

      {results && <Results results={results} proposals={proposals} onClose={() => setResults(null)} />}

      <AuditLog writes={writes} />

      {decided.length > 0 && (
        <details className="rounded-md border border-line bg-panel">
          <summary className="cursor-pointer px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-ink-2">Decided ({decided.length})</summary>
          <ul className="divide-y divide-line border-t border-line text-[12px]">
            {decided.slice(0, 100).map((p) => (
              <li key={p.id} className="flex flex-wrap gap-x-3 px-3 py-1.5">
                <span className="w-20 uppercase tracking-wide text-muted">{p.status}</span>
                <span className="w-24">{KIND_LABEL[p.kind]}</span>
                <span className="min-w-0 flex-1 truncate">{p.title}</span>
                <PriceDiff before={p.before?.price ?? null} after={p.after.price} />
                {p.note && <span className="w-full text-[11px] text-muted">{p.note}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function PriceDiff({ before, after }: { before: number | null; after: number }) {
  return (
    <span className="num whitespace-nowrap">
      {before !== null && <><Money value={before} className="text-muted line-through" /> → </>}
      <Money value={after} />
    </span>
  );
}

function OtherFields({ before, after }: { before: ListingValues | null; after: ListingValues }) {
  if (!before) {
    return (
      <span>
        {GRADE_LABEL[after.condition]} / {after.sleeveCondition ? GRADE_LABEL[after.sleeveCondition] : '—'} · {after.status === 'for-sale' ? <span className="text-warn">publish For Sale</span> : 'Draft'}
        {after.allowOffers ? ' · offers on' : ''}
      </span>
    );
  }
  const diffs: string[] = [];
  if (before.condition !== after.condition) diffs.push(`media ${GRADE_LABEL[before.condition]} → ${GRADE_LABEL[after.condition]}`);
  if (before.sleeveCondition !== after.sleeveCondition) diffs.push('sleeve changed');
  if (before.comments !== after.comments) diffs.push('comments changed');
  if (before.allowOffers !== after.allowOffers) diffs.push(`offers ${after.allowOffers ? 'on' : 'off'}`);
  return <span className="text-muted">{diffs.length ? diffs.join(' · ') : 'unchanged'}</span>;
}

function RequestBox({ req }: { req: WriteRequest }) {
  return (
    <pre className="max-h-[260px] overflow-auto rounded-sm border border-line bg-bg p-2 font-mono text-[11px] leading-snug text-ink-2">
      {`${req.method} ${req.url}\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${JSON.stringify(req.body, null, 2)}`}
    </pre>
  );
}

function Results({ results, proposals, onClose }: { results: readonly ApproveResult[]; proposals: readonly ListingProposal[]; onClose: () => void }) {
  const title = (id: string) => proposals.find((p) => p.id === id)?.title ?? id;
  return (
    <Panel title="Result" right={<Button kind="ghost" onClick={onClose}>close ✕</Button>}>
      <ul className="space-y-3 p-3 text-[12px]">
        {results.map((r) => (
          <li key={r.proposalId} className="space-y-1">
            <div>
              <span className={r.ok ? (r.dryRun ? 'text-warn' : 'text-live') : 'text-neg'}>
                {r.ok ? (r.dryRun ? '◌ DRY RUN: nothing sent' : '● SENT') : '⊘ NOT SENT'}
              </span>{' '}
              · {title(r.proposalId)}
              {r.error && <span className="text-neg"> · {r.error}</span>}
            </div>
            {r.request && (
              <>
                <div className="text-[11px] text-muted">{r.dryRun ? 'The exact request it would send (token redacted):' : 'The request it sent (token redacted):'}</div>
                <RequestBox req={r.request} />
              </>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function AuditLog({ writes }: { writes: readonly MarketplaceWrite[] }) {
  const repo = useRepository();
  const [open, setOpen] = useState<string | null>(null);
  const revert = useMutation((r, id: string) => r.proposeRevert(id));
  const [queued, setQueued] = useState<string | null>(null);
  return (
    <Panel title={`Audit log (${writes.length})`}>
      <p className="px-3 pt-2 text-[11px] text-muted">
        Every approval: previous values, new values, the request, Discogs' response and when. Append-only: entries are never edited or deleted.
        Revert proposes the old values back through the queue above.
      </p>
      {writes.length === 0 ? (
        <p className="p-3 text-[12px] text-muted">Nothing approved yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="grid-table min-w-[860px]">
            <thead>
              <tr>
                <th className="text-left">When</th>
                <th className="text-left">Result</th>
                <th className="text-left">Change</th>
                <th className="text-left">Listing</th>
                <th className="text-right">Price</th>
                <th className="text-left">Response</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {writes.map((w) => {
                const r = w.result;
                const canRevert = !r.dryRun && r.ok && w.kind !== 'create' && w.before !== null && !repo.isMock;
                return (
                  <Fragment key={w.id}>
                    <tr className="cursor-pointer" onClick={() => setOpen(open === w.id ? null : w.id)}>
                      <td className="num whitespace-nowrap text-ink-2">{fmtDateTime(w.at)}</td>
                      <td className="whitespace-nowrap">
                        <span className={r.dryRun ? 'text-warn' : r.ok ? 'text-live' : 'text-neg'}>{r.dryRun ? '◌ dry run' : r.ok ? '● applied' : '⊘ failed'}</span>
                      </td>
                      <td>{KIND_LABEL[w.kind]}</td>
                      <td className="max-w-[260px] truncate">{w.title}</td>
                      <td className="text-right"><PriceDiff before={w.before?.price ?? null} after={w.after.price} /></td>
                      <td className="max-w-[220px] truncate text-[11px] text-muted">{r.response ? `HTTP ${r.response.status}` : r.dryRun ? 'not sent' : '—'}{r.error ? ` · ${r.error}` : ''}</td>
                      <td className="text-right" onClick={(e) => e.stopPropagation()}>
                        {canRevert && (
                          <Button disabled={revert.busy} title="Propose the previous values back, through Review" onClick={async () => { if (await revert.run(w.id)) setQueued(w.id); }}>
                            {queued === w.id ? 'Queued' : 'Revert'}
                          </Button>
                        )}
                      </td>
                    </tr>
                    {open === w.id && (
                      <tr>
                        <td colSpan={7} className="bg-panel-2">
                          <div className="grid gap-2 p-2 lg:grid-cols-2">
                            <div><div className="mb-1 text-[11px] text-muted">Request</div><RequestBox req={r.request} /></div>
                            <div>
                              <div className="mb-1 text-[11px] text-muted">Response</div>
                              <pre className="max-h-[260px] overflow-auto rounded-sm border border-line bg-bg p-2 font-mono text-[11px] text-ink-2">
                                {r.response ? `HTTP ${r.response.status}\n${JSON.stringify(r.response.body, null, 2)}` : r.dryRun ? 'Dry run: nothing was sent.' : (r.error ?? '—')}
                              </pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="px-3 pb-2"><FormError error={revert.error} /></div>
    </Panel>
  );
}

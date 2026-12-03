import { useState } from 'react';
import { useAutoRefresh, useMutation, useQuery, useRepository } from '../data/RepositoryContext';
import { fmtDateTime, intFmt, relTime } from '../lib/format';
import type { DropSource, SourceStatus, SourceVerification } from '../types';
import { Button, ErrorBox, FormError, Loading, Panel } from '../components/ui';
import { EventList, SourceHealthBadge } from '../components/sources';
import { AddDropPanel } from './AddDropPanel';

const host = (url: string) => new URL(url).host.replace(/^www\./, '');

export function SourcesScreen() {
  useAutoRefresh(30_000);
  const repo = useRepository();
  const now = repo.asOf();
  const sources = useQuery((r) => r.listSources(), []);
  const events = useQuery((r) => r.listSourceEvents({ limit: 40 }), []);
  const [lead, setLead] = useState<DropSource | null>(null);

  if (sources.status === 'loading') return <Loading />;
  if (sources.status === 'error') return <ErrorBox error={sources.error} />;
  const all = sources.data;
  const polled = all.filter((s) => s.source.method === 'shopify_json');
  const leads = all.filter((s) => s.source.method !== 'shopify_json');
  const count = (h: SourceStatus['health']) => polled.filter((s) => s.health === h).length;
  const recent = events.status === 'ready' ? events.data : [];
  const last24h = recent.filter((e) => now.getTime() - Date.parse(e.detectedAt) < 86_400_000).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <h1 className="text-base font-semibold">Sources</h1>
        <span className="min-w-0 text-ink-2">
          <span className="num">{polled.filter((s) => s.source.enabled).length}</span> of {polled.length} stores enabled ·{' '}
          <span className="num text-live">{count('ok')}</span> ok · <span className="num text-warn">{count('backing-off')}</span> backing off ·{' '}
          <span className="num text-neg">{count('blocked') + count('robots-disallowed')}</span> blocked ·{' '}
          <span className="num">{last24h}</span> events in 24h
        </span>
      </div>
      <p className="max-w-[900px] text-[12px] text-muted">
        Monitor and alert only: the monitor reads each enabled store's public <code className="font-mono">/products.json</code> and
        its <code className="font-mono">robots.txt</code>, and nothing else. No cart, checkout, login or queue. Sources are enabled by
        hand in <code className="font-mono">drop_sources.json</code> after you've read the store's terms; run{' '}
        <code className="font-mono">npm run verify-sources</code> first. Each store is polled no more often than its{' '}
        <code className="font-mono">poll_minutes</code>, plus 0–20% jitter.
      </p>

      {lead && <AddDropPanel lead={lead} onClose={() => setLead(null)} />}

      <Panel title={`Recent events${recent.length ? ` (${recent.length})` : ''}`}>
        {events.status === 'error' ? (
          <FormError error={events.error.message} />
        ) : (
          <EventList
            events={recent}
            now={now}
            empty="No events yet. A store's first poll only saves a baseline; new products, new variants, restocks and price changes show up from the second poll on."
          />
        )}
      </Panel>

      <Panel title={`Polled stores (${polled.length})`}>
        <div className="hidden grid-cols-[minmax(200px,2fr)_120px_96px_96px_56px_minmax(150px,1.3fr)_150px] gap-x-3 border-b border-line px-3 py-1.5 text-[11px] uppercase tracking-wider text-muted lg:grid">
          <span>Store</span><span>Status</span><span>Last poll</span><span>Next poll</span><span className="text-right">Events</span><span>Verified</span><span />
        </div>
        <ul className="divide-y divide-line">
          {polled.map((s) => <PolledRow key={s.source.id} s={s} now={now} />)}
        </ul>
      </Panel>

      <Panel title={`Lead sources: never fetched (${leads.length})`}>
        <ul className="divide-y divide-line">
          {leads.map((s) => (
            <li key={s.source.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-3 py-2">
              <div className="min-w-0 flex-1 basis-[280px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{s.source.name}</span>
                  <span className="rounded-sm border border-line px-1 text-[10px] uppercase tracking-wide text-ink-2">
                    {s.source.method === 'announcement_only' ? 'announcement-only' : 'manual'}
                  </span>
                  {s.demo && <span className="text-[10px] uppercase tracking-wide text-warn">demo</span>}
                </div>
                <p className="mt-0.5 text-[12px] text-muted">{s.source.notes}</p>
              </div>
              <Button onClick={() => setLead(s.source)}>+ Add lead</Button>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function VerifiedCell({ v, now }: { v: SourceVerification | null; now: Date }) {
  if (!v) return <span className="text-muted">not verified</span>;
  const good = v.reachable && v.shopify === 'yes' && (v.robots === 'allowed' || v.robots === 'no-robots');
  return (
    <span className={good ? 'text-ink-2' : 'text-warn'} title={`${v.note} (checked ${fmtDateTime(v.checkedAt)})`}>
      <span aria-hidden>{good ? '✓ ' : '! '}</span>
      {!v.reachable ? 'unreachable' : `shopify ${v.shopify} · robots ${v.robots === 'no-robots' ? 'none' : v.robots}`}
      <span className="text-muted"> · {relTime(v.checkedAt, now)}</span>
    </span>
  );
}

function PolledRow({ s, now }: { s: SourceStatus; now: Date }) {
  const repo = useRepository();
  const [open, setOpen] = useState(false);
  const poll = useMutation((r, id: string) => r.pollSourceNow(id));
  const clear = useMutation((r, id: string) => r.clearSourceBlock(id));
  const canPoll = !repo.isMock && s.source.enabled && !['blocked', 'paused', 'disabled'].includes(s.health);
  const label = (t: string) => <span className="text-[11px] uppercase tracking-wider text-muted lg:hidden">{t} </span>;

  return (
    <li className={s.source.enabled ? '' : 'opacity-75'}>
      <div className="grid grid-cols-2 items-center gap-x-3 gap-y-1 px-3 py-2 text-[12px] sm:grid-cols-4 lg:grid-cols-[minmax(200px,2fr)_120px_96px_96px_56px_minmax(150px,1.3fr)_150px]">
        <div className="col-span-2 min-w-0 sm:col-span-4 lg:col-span-1">
          <button type="button" onClick={() => setOpen((v) => !v)} className="text-left hover:underline" aria-expanded={open}>
            <span aria-hidden className="mr-1 text-muted">{open ? '▾' : '▸'}</span>
            <span className="font-semibold">{s.source.name}</span>
          </button>
          <div className="truncate pl-4 text-[11px] text-muted">
            {host(s.source.url)} · tier {s.source.tier} · every ≥{s.source.pollMinutes}m
            {s.demo && <span className="text-warn"> · demo</span>}
          </div>
        </div>
        <div><SourceHealthBadge health={s.health} /></div>
        <div className="num !text-left">{label('last')}{s.lastPollAt ? relTime(s.lastPollAt, now) : '—'}</div>
        <div className="num !text-left">{label('next')}{s.nextPollAt ? relTime(s.nextPollAt, now) : '—'}</div>
        <div className="num !text-left lg:!text-right">{label('events')}{intFmt(s.eventsFound)}</div>
        <div className="col-span-2 min-w-0 truncate sm:col-span-3 lg:col-span-1">{label('verified')}<VerifiedCell v={s.verification} now={now} /></div>
        <div className="col-span-2 flex gap-2 empty:hidden sm:col-span-4 lg:col-span-1 lg:justify-end">
          {s.health === 'blocked' ? (
            <Button kind="danger" onClick={() => void clear.run(s.source.id)} disabled={clear.busy} title="Only after you've checked the store is OK with being polled">
              Clear block
            </Button>
          ) : (
            canPoll && (
              <Button onClick={() => void poll.run(s.source.id)} disabled={poll.busy} title="Still bound by the poll_minutes floor and any backoff">
                {poll.busy ? 'Polling…' : 'Poll now'}
              </Button>
            )
          )}
        </div>
      </div>
      <div className={`px-3 pb-2 pl-7 text-[12px] ${s.health === 'disabled' ? 'text-muted' : 'text-ink-2'}`}>{s.healthNote}</div>
      <FormError error={poll.error ?? clear.error} />
      {open && <SourceDetail s={s} now={now} />}
    </li>
  );
}

function SourceDetail({ s, now }: { s: SourceStatus; now: Date }) {
  const events = useQuery((r) => r.listSourceEvents({ sourceId: s.source.id, limit: 50 }), [s.source.id]);
  const p = s.lastPoll;
  return (
    <div className="space-y-3 border-t border-line bg-bg/40 px-3 py-3 pl-7 text-[12px]">
      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <p><span className="text-muted">URL: </span><span className="font-mono">{s.source.url}</span></p>
        <p><span className="text-muted">Shopify confirmed in registry: </span>{s.source.platformVerified ? 'yes' : 'no, run verify-sources'}</p>
        <p className="sm:col-span-2"><span className="text-muted">Notes: </span>{s.source.notes || '—'}</p>
        {s.verification && <p className="sm:col-span-2"><span className="text-muted">Verify ({fmtDateTime(s.verification.checkedAt)}): </span>{s.verification.note}</p>}
        {p && (
          <p className="sm:col-span-2">
            <span className="text-muted">Last good poll ({relTime(p.at, now)}): </span>
            {intFmt(p.products)} products over {p.pages} page{p.pages === 1 ? '' : 's'}, {intFmt(p.vinylProducts)} vinyl,{' '}
            {intFmt(p.filteredOut.length)} filtered out{p.baseline ? ', saved as the baseline' : `, ${p.events} event${p.events === 1 ? '' : 's'}`}
            {p.truncated && <span className="text-warn">. Stopped at the page cap, so some products weren't seen.</span>}
          </p>
        )}
      </div>

      {p && p.filteredOut.length > 0 && (
        <details>
          <summary className="cursor-pointer text-ink-2">Filtered out as not vinyl ({p.filteredOut.length}): check for records the filter missed</summary>
          <div className="mt-2 max-h-[280px] overflow-auto rounded-sm border border-line">
            <table className="grid-table w-full">
              <thead><tr><th>Product</th><th>Type</th><th>Why</th></tr></thead>
              <tbody>
                {p.filteredOut.map((f) => (
                  <tr key={f.productId}>
                    <td className="max-w-[340px] truncate">{f.title}</td>
                    <td className="text-muted">{f.productType || '—'}</td>
                    <td className="text-ink-2">{f.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-muted">The rules are term lists in <code className="font-mono">server/vinylFilter.ts</code>.</p>
        </details>
      )}

      <div className="rounded-sm border border-line">
        {events.status === 'ready' ? (
          <EventList events={events.data} now={now} showSource={false} empty="No events from this store yet." />
        ) : events.status === 'error' ? (
          <FormError error={events.error.message} />
        ) : (
          <p className="p-3 text-muted">Loading events…</p>
        )}
      </div>
    </div>
  );
}

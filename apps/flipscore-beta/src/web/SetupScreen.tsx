/**
 * The web version's Setup page: a step-by-step guide to connecting Discogs,
 * plus the write switch, the drops feed, backups and the account.
 */

import { useRef, useState, type ReactNode } from 'react';
import type { WebSettings } from '../../server/browser/protocol';
import { Button, Field, FormError, Panel, TextInput } from '../components/ui';
import { useInvalidate } from '../data/RepositoryContext';
import type { FeedSyncStatus } from './feedSync';
import { loadSettings, saveSettings } from './settings';
import { supabase } from './supabase';
import type { WorkerClient } from './workerClient';

const ext = (href: string, children: ReactNode) => (
  <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">{children} ↗</a>
);

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <Panel title={<span className="inline-flex items-center gap-2"><span className={`num inline-flex h-5 w-5 items-center justify-center rounded-full border text-[11px] ${done ? 'border-pos bg-pos text-white' : 'border-line-strong'}`}>{done ? '✓' : n}</span> {title}</span>}>
      <div className="space-y-3 p-3 text-[13px]">{children}</div>
    </Panel>
  );
}

export function SetupScreen({ client, email, feed, storage }: {
  client: WorkerClient;
  email: string;
  feed: FeedSyncStatus;
  storage: { persistent: boolean; note: string };
}) {
  const [saved, setSaved] = useState<WebSettings>(() => loadSettings());
  const [token, setToken] = useState(saved.discogsToken ?? '');
  const [username, setUsername] = useState(saved.discogsUsername ?? '');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const invalidate = useInvalidate();

  async function apply(next: WebSettings): Promise<boolean> {
    if (!saveSettings(next)) {
      setError("This browser won't let FlipScore store settings (private window or blocked site data?).");
      return false;
    }
    setSaved(next);
    await client.call({ kind: 'configure', settings: next });
    invalidate();
    return true;
  }

  async function connect() {
    setBusy(true);
    setError(null);
    setCheck(null);
    try {
      const t = token.trim();
      const u = username.trim().replace(/^.*discogs\.com\/(user|seller)\//i, '').replace(/[/?#].*$/, '');
      if (!t) throw new Error('Paste your Discogs token first.');
      if (!u) throw new Error('Enter your Discogs username too (it decides whose listings are imported).');
      setUsername(u);
      if (!(await apply({ ...saved, discogsToken: t, discogsUsername: u }))) return;
      // A cheap authenticated call: does Discogs accept the token?
      const r = await client.call<{ status: number; data: unknown }>({ kind: 'request', method: 'GET', path: '/api/discogs/search?q=Nirvana%20Nevermind', body: undefined });
      if (r.status === 200) setCheck({ ok: true, text: 'Discogs accepted the token. Next: steps 2 and 3.' });
      else {
        const msg = (r.data as { error?: string } | null)?.error ?? `HTTP ${r.status}`;
        setCheck({ ok: false, text: /401|unauthori|invalid/i.test(msg) ? 'Discogs rejected the token. Copy it again from the Developers page (the whole string).' : `Couldn't check: ${msg}` });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function forget() {
    setToken('');
    setCheck(null);
    await apply({ ...saved, discogsToken: null });
  }

  const connected = !!saved.discogsToken && !!saved.discogsUsername;

  return (
    <div className="max-w-[860px] space-y-3">
      <div>
        <h1 className="text-base font-semibold">Setup</h1>
        <p className="text-ink-2">
          FlipScore checks your Discogs listings against the market, tells you what's underpriced or overpriced, and shows new record drops with a
          flip score. It runs entirely in this browser. Three steps to get going:
        </p>
      </div>

      <Step n={1} title="Connect your Discogs account" done={connected && check?.ok !== false}>
        <ol className="list-decimal space-y-1 pl-5 text-ink-2">
          <li>Sign in at discogs.com, then open {ext('https://www.discogs.com/settings/developers', 'Settings → Developers')}.</li>
          <li>Click <b className="text-ink">Generate new token</b> and copy the long string it shows.</li>
          <li>Paste it below, with your Discogs username (the name in your profile link: discogs.com/user/<i>yourname</i>).</li>
        </ol>
        <form
          className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_220px_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
        >
          <Field label="Discogs token">
            <div className="flex gap-1">
              <TextInput
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="e.g. AbCdEf123…"
                autoComplete="off"
                spellCheck={false}
                aria-label="Discogs token"
              />
              <Button kind="ghost" onClick={() => setShowToken((v) => !v)}>{showToken ? 'hide' : 'show'}</Button>
            </div>
          </Field>
          <Field label="Discogs username">
            <TextInput value={username} onChange={(e) => setUsername(e.target.value)} placeholder="yourname" autoComplete="off" spellCheck={false} />
          </Field>
          <Button type="submit" kind="primary" disabled={busy}>{busy ? 'Checking…' : connected ? 'Save & check' : 'Connect'}</Button>
        </form>
        <FormError error={error} />
        {check && <p className={check.ok ? 'text-pos' : 'text-neg'}>{check.ok ? '✓' : '✗'} {check.text}</p>}
        <p className="text-[12px] text-muted">
          The token works like a password for your Discogs account. FlipScore keeps it in this browser only and sends it only to Discogs. Anyone who
          can use this browser profile could use it, so don't set this up on a shared computer. You can cancel it any time on the same Discogs page
          {connected && (
            <>
              {' '}or <button type="button" className="underline" onClick={() => void forget()}>remove it from this browser</button>
            </>
          )}.
        </p>
      </Step>

      <Step n={2} title="Fill in your Discogs seller settings">
        <p className="text-ink-2">
          Discogs only gives price suggestions to accounts with {ext('https://www.discogs.com/settings/seller', 'seller settings')} filled in (you
          don't need any listings). Without them, FlipScore can still use your own past sales, but most listings will say "can't judge".
        </p>
      </Step>

      <Step n={3} title="Import your listings">
        <p className="text-ink-2">
          Go to <a href="#/listings" className="underline">Listings</a> and click <b className="text-ink">Import from Discogs</b>. It reads every listing
          and your orders, then judges each price against the market. Judging is paced to Discogs' rate limit (about 5 seconds per
          listing, so a few hundred listings take a while); keep the tab open and keep using the app meanwhile. Nothing changes on Discogs.
        </p>
        <ul className="list-disc space-y-1 pl-5 text-[12px] text-muted">
          <li>Listings with no purchase cost go to <b>Needs cost</b>: enter what you paid to see profit, or $0 for records you got for free.</li>
          <li><a href="#/drops" className="underline">Drops</a> shows new releases from the shared feed with a flip score: whether buying to resell is likely to pay.</li>
        </ul>
      </Step>

      <Panel title="Changing listings on Discogs">
        <div className="space-y-2 p-3 text-[13px]">
          <p className="text-ink-2">
            Suggested price changes and new listings wait in <a href="#/review" className="underline">Review</a> until you approve them. While this switch
            is off, approving is a dry run: it shows exactly what would be sent to Discogs and sends nothing.
          </p>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={saved.writesEnabled}
              onChange={(e) => void apply({ ...saved, writesEnabled: e.target.checked })}
            />
            <span>Let approved changes update my Discogs listings {saved.writesEnabled ? <b className="text-warn">(ON: approvals are sent to Discogs)</b> : <span className="text-muted">(off: dry runs)</span>}</span>
          </label>
          <p className="text-[12px] text-muted">FlipScore never deletes listings, never changes anything on its own, and never touches orders or messages.</p>
        </div>
      </Panel>

      <Panel title="Drops feed">
        <div className="space-y-1 p-3 text-[13px]">
          <p><span className="text-muted">Status: </span><span className={feed.enabled ? 'text-pos' : 'text-warn'}>{feed.note}</span></p>
          {feed.received > 0 && <p className="text-ink-2"><span className="num">{feed.received}</span> drop update(s) received since this page opened.</p>}
          <p className="text-[12px] text-muted">
            New drops are found by a drop monitor on the feed owner's computer, so the feed updates while that computer is on. They show up here within
            seconds while this page is open.
          </p>
        </div>
      </Panel>

      <BackupPanel client={client} storage={storage} />
      <AccountPanel email={email} />
    </div>
  );
}

function BackupPanel({ client, storage }: { client: WorkerClient; storage: { persistent: boolean; note: string } }) {
  const file = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function exportDb() {
    setMsg(null);
    try {
      const bytes = await client.call<Uint8Array>({ kind: 'export' });
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/vnd.sqlite3' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `flipscore-backup-${new Date().toISOString().slice(0, 10)}.sqlite`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setMsg({ ok: true, text: 'Backup downloaded.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  async function importDb(f: File) {
    if (!window.confirm(`Replace everything in this browser with "${f.name}"? Make a backup first if you're unsure.`)) return;
    try {
      const buf = await f.arrayBuffer();
      const r = await client.call<{ drops: number; lots: number }>({ kind: 'import', bytes: buf }, [buf]);
      setMsg({ ok: true, text: `Restored: ${r.lots} inventory lot(s), ${r.drops} drop(s). Reloading…` });
      setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <Panel title="Your data">
      <div className="space-y-2 p-3 text-[13px]">
        <p className={storage.persistent ? 'text-ink-2' : 'text-warn'}>
          {storage.persistent
            ? 'Your inventory, listings, judgments and track record are saved in this browser on this computer. Clearing this site\'s data in your browser deletes them, and they don\'t follow you to another computer, so download a backup now and then.'
            : `⚠ ${storage.note}`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => void exportDb()}>Download backup</Button>
          <Button onClick={() => file.current?.click()}>Restore from backup…</Button>
          <input
            ref={file}
            type="file"
            accept=".sqlite,.db,application/vnd.sqlite3,application/octet-stream"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void importDb(f);
            }}
          />
        </div>
        {msg && <p className={msg.ok ? 'text-pos' : 'text-neg'}>{msg.text}</p>}
        <p className="text-[12px] text-muted">The backup holds your FlipScore data, not your Discogs token or password.</p>
      </div>
    </Panel>
  );
}

function AccountPanel({ email }: { email: string }) {
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function change() {
    setMsg(null);
    if (pw.length < 8) return setMsg({ ok: false, text: 'Use at least 8 characters.' });
    const { error } = await supabase!.auth.updateUser({ password: pw });
    setPw('');
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Password changed.' });
  }

  return (
    <Panel title="Account">
      <div className="space-y-2 p-3 text-[13px]">
        <p>
          Signed in as <b>{email}</b>.{' '}
          <button type="button" className="underline" onClick={() => void supabase!.auth.signOut()}>Sign out</button>
        </p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void change();
          }}
        >
          <Field label="New password">
            <TextInput type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button type="submit">Change password</Button>
        </form>
        {msg && <p className={msg.ok ? 'text-pos' : 'text-neg'}>{msg.text}</p>}
        <p className="text-[12px] text-muted">
          Signing out stops the drops feed in this browser. Your FlipScore data and Discogs token stay here until you clear them.
        </p>
      </div>
    </Panel>
  );
}

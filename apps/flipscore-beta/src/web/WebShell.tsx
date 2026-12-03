/**
 * The web version's outer shell: sign in (Supabase), then the normal app,
 * talking to the in-browser worker and fed by the shared drops feed.
 */

import { StrictMode, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import App from '../App';
import { LiveRepository } from '../data/liveRepository';
import { RepositoryProvider, useInvalidate, useQuery } from '../data/RepositoryContext';
import { Button, Field, FormError, TextInput } from '../components/ui';
import { startFeedSync, type FeedSyncStatus } from './feedSync';
import { loadSettings } from './settings';
import { SetupScreen } from './SetupScreen';
import { supabase } from './supabase';
import type { WorkerClient } from './workerClient';

export type Storage = { persistent: boolean; note: string };

export function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-[420px] space-y-4">
        <div className="flex items-center gap-2 font-mono text-sm font-semibold tracking-widest">
          <svg width="18" height="18" viewBox="0 0 32 32" aria-hidden>
            <circle cx="16" cy="16" r="14" fill="none" stroke="var(--text)" strokeWidth="2" />
            <circle cx="16" cy="16" r="8" fill="none" stroke="var(--pos)" strokeWidth="2" />
            <circle cx="16" cy="16" r="2.5" fill="var(--pos)" />
          </svg>
          FLIPSCORE <span className="rounded-sm border border-line-strong px-1 text-[9px] tracking-wider text-ink-2">BETA</span>
        </div>
        {children}
      </div>
    </div>
  );
}

function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const { error: e } = await supabase!.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (e) setError(/invalid login/i.test(e.message) ? 'Wrong email or password.' : e.message);
  }

  return (
    <Centered>
      <form
        className="space-y-3 rounded-md border border-line bg-panel p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1 className="text-base font-semibold">Sign in</h1>
        <Field label="Email">
          <TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
        </Field>
        <Field label="Password">
          <TextInput type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        <FormError error={error} />
        <Button type="submit" kind="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
        <p className="text-[12px] text-muted">
          FlipScore is invite-only. Your login comes from the person who invited you; if you've lost your password, ask them for a new one.
        </p>
      </form>
    </Centered>
  );
}

/** Inside the provider: refresh every screen when new feed data lands. */
function FeedRefresher({ received }: { received: number }) {
  const invalidate = useInvalidate();
  useEffect(() => {
    if (received > 0) invalidate();
  }, [received, invalidate]);
  return null;
}

function DiscogsBanner() {
  const st = useQuery((r) => r.status(), []);
  if (st.status !== 'ready' || st.data.discogs.authenticated) return null;
  return <span>⚠ Discogs isn't connected yet: see <a href="#/setup" className="underline">Setup</a>.</span>;
}

function SignedIn({ client, storage, email }: { client: WorkerClient; storage: Storage; email: string }) {
  const repo = useMemo(
    () => new LiveRepository('./api', { fetchImpl: client.fetch, sourceLabel: 'Web (runs in this browser · Discogs · shared drops feed)' }),
    [client],
  );
  const [feed, setFeed] = useState<FeedSyncStatus>({ enabled: false, note: 'Connecting to the shared feed…', lastSyncAt: null, received: 0 });

  useEffect(() => startFeedSync(supabase!, client, setFeed), [client]);
  useEffect(() => {
    // First visit: start on the guide.
    if (!loadSettings().discogsToken && !window.location.hash) window.location.hash = '#/setup';
  }, []);

  return (
    <RepositoryProvider repository={repo}>
      <FeedRefresher received={feed.received} />
      <App
        web={{
          setup: () => <SetupScreen client={client} email={email} feed={feed} storage={storage} />,
          footer: 'Your data stays in this browser; drops come from the shared feed.',
          banner: (
            <>
              {!storage.persistent && <span>⚠ {storage.note}</span>}
              <DiscogsBanner />
            </>
          ),
        }}
      />
    </RepositoryProvider>
  );
}

export function WebShell({ client, storage }: { client: WorkerClient; storage: Storage }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!supabase) {
    return (
      <Centered>
        <p className="text-neg">This copy of FlipScore was built without its sign-in settings (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY).</p>
      </Centered>
    );
  }
  if (session === undefined) return <Centered><p className="text-muted">Loading…</p></Centered>;
  if (!session) return <SignIn />;
  return <SignedIn key={session.user.id} client={client} storage={storage} email={session.user.email ?? ''} />;
}

export function WebRoot({ client, storage }: { client: WorkerClient; storage: Storage }) {
  return (
    <StrictMode>
      <WebShell client={client} storage={storage} />
    </StrictMode>
  );
}

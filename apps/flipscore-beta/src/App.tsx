import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useRepository } from './data/RepositoryContext';
import { WriteModeBanner } from './components/listings';
import { ListingsScreen } from './screens/ListingsScreen';
import { ReviewScreen } from './screens/ReviewScreen';
import { feeRatesUnverified } from './lib/derive';
import { fmtDateTime } from './lib/format';
import { DropsScreen } from './screens/DropsScreen';
import { DropDetailScreen } from './screens/DropDetailScreen';
import { InventoryScreen } from './screens/InventoryScreen';
import { TrackRecordScreen } from './screens/TrackRecordScreen';
import { ConnectionPill, ConnectionsScreen } from './screens/ConnectionsScreen';
import { SourcesScreen } from './screens/SourcesScreen';

// ---------------------------------------------------------------------------
// Hash routing: works on static hosting with no server rewrites.
// ---------------------------------------------------------------------------

export type Route =
  | { name: 'drops' }
  | { name: 'drop'; id: string }
  | { name: 'inventory' }
  | { name: 'track-record' }
  | { name: 'sources' }
  | { name: 'listings'; key: string | null }
  | { name: 'review' }
  | { name: 'connections' }
  | { name: 'setup' };

function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'drops' && parts[1]) return { name: 'drop', id: decodeURIComponent(parts[1]) };
  if (parts[0] === 'inventory') return { name: 'inventory' };
  if (parts[0] === 'track-record') return { name: 'track-record' };
  if (parts[0] === 'connections') return { name: 'connections' };
  if (parts[0] === 'sources') return { name: 'sources' };
  if (parts[0] === 'listings') return { name: 'listings', key: parts[1] ? decodeURIComponent(parts[1]) : null };
  if (parts[0] === 'review') return { name: 'review' };
  if (parts[0] === 'setup') return { name: 'setup' };
  return { name: 'drops' };
}

function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      const next = parseHash(window.location.hash);
      setRoute((prev) => {
        // Opening or closing the listing drawer keeps your place in the table.
        if (!(prev.name === 'listings' && next.name === 'listings')) window.scrollTo(0, 0);
        return next;
      });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

// ---------------------------------------------------------------------------
// Theme: dark by default; the choice is a per-viewer convenience.
// ---------------------------------------------------------------------------

type Theme = 'dark' | 'light';
const THEME_KEY = 'flipscore.theme';

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* storage unavailable: theme just won't persist */
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))];
}

// ---------------------------------------------------------------------------

const NAV: { href: string; label: string; match: Route['name'][] }[] = [
  { href: '#/drops', label: 'Drops', match: ['drops', 'drop'] },
  { href: '#/inventory', label: 'Inventory', match: ['inventory'] },
  { href: '#/listings', label: 'Listings', match: ['listings'] },
  { href: '#/review', label: 'Review', match: ['review'] },
  { href: '#/track-record', label: 'Track record', match: ['track-record'] },
  { href: '#/sources', label: 'Sources', match: ['sources'] },
];

/** What the web version (GitHub Pages) adds: its Setup page, and where data lives. */
export interface WebExtras {
  setup: () => ReactNode;
  footer: string;
  /** Warnings for the header strip (e.g. "can't save in this browser"). */
  banner?: ReactNode;
}

export default function App({ web }: { web?: WebExtras } = {}) {
  const route = useRoute();
  // The web version has no monitor of its own (drops come from the shared feed), so Setup replaces Sources.
  const nav = web ? [...NAV.filter((n) => n.href !== '#/sources'), { href: '#/setup', label: 'Setup', match: ['setup'] as Route['name'][] }] : NAV;
  const [theme, toggleTheme] = useTheme();
  const repo = useRepository();
  const unverified = feeRatesUnverified();
  const market = useQuery((r) => r.marketplaceStatus(), []);
  const pending = market.status === 'ready' ? market.data.pendingProposals : 0;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2">
          <a href="#/drops" className="flex items-center gap-2 font-mono text-sm font-semibold tracking-widest">
            <svg width="16" height="16" viewBox="0 0 32 32" aria-hidden>
              <circle cx="16" cy="16" r="14" fill="none" stroke="var(--text)" strokeWidth="2" />
              <circle cx="16" cy="16" r="8" fill="none" stroke="var(--pos)" strokeWidth="2" />
              <circle cx="16" cy="16" r="2.5" fill="var(--pos)" />
            </svg>
            FLIPSCORE <span className="rounded-sm border border-line-strong px-1 text-[9px] tracking-wider text-ink-2">BETA</span>
          </a>
          <nav className="flex flex-wrap gap-1" aria-label="Primary">
            {nav.map((n) => {
              const active = n.match.includes(route.name);
              return (
                <a
                  key={n.href}
                  href={n.href}
                  aria-current={active ? 'page' : undefined}
                  className={`rounded-sm px-2.5 py-1 text-[13px] ${
                    active ? 'bg-panel-2 text-ink' : 'text-muted hover:text-ink-2'
                  }`}
                >
                  {n.label}
                  {n.href === '#/review' && pending > 0 && (
                    <span className="num ml-1 rounded-sm bg-pos px-1 text-[10px] font-semibold text-white" aria-label={`${pending} waiting for review`}>{pending}</span>
                  )}
                </a>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-xs text-muted">
            <ConnectionPill />
            {repo.isMock && <span className="num hidden sm:inline">as of {fmtDateTime(repo.asOf().toISOString())}</span>}
            <button
              type="button"
              onClick={toggleTheme}
              className="rounded-sm border border-line px-2 py-0.5 hover:text-ink-2"
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            >
              {theme === 'dark' ? '☀ light' : '☾ dark'}
            </button>
          </div>
        </div>
        <div className="border-t border-line bg-panel px-4 py-1 text-[11px] text-warn">
          <div className="mx-auto flex max-w-[1400px] flex-wrap gap-x-4 [&>span]:min-w-0">
            {repo.isMock && <span>⚠ Mock data: all releases, prices and outcomes are fabricated.</span>}
            {web?.banner}
            {unverified && <span>⚠ Fee rates are unverified placeholders. Check the sources before trusting any net figure.</span>}
            {market.status === 'ready' && <WriteModeBanner mode={market.data.writeMode} web={!!web} />}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] px-4 py-4">
        {route.name === 'drops' && <DropsScreen />}
        {route.name === 'drop' && <DropDetailScreen id={route.id} />}
        {route.name === 'inventory' && <InventoryScreen />}
        {route.name === 'track-record' && <TrackRecordScreen />}
        {route.name === 'connections' && <ConnectionsScreen />}
        {route.name === 'sources' && <SourcesScreen />}
        {route.name === 'listings' && <ListingsScreen selected={route.key} />}
        {route.name === 'review' && <ReviewScreen />}
        {route.name === 'setup' && (web ? web.setup() : <ConnectionsScreen />)}
      </main>

      <footer className="mx-auto max-w-[1400px] px-4 pb-6 text-[11px] text-muted">
        Data source: {repo.sourceLabel}. {web ? web.footer : repo.isMock ? 'Demo build, no network requests.' : 'Your data stays in a local SQLite file.'} Not financial advice.
      </footer>
    </div>
  );
}

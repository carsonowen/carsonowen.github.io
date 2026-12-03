import { useQuery, useRepository } from '../data/RepositoryContext';
import type { ConnectionStatus } from '../types';
import { ErrorBox, Loading, Panel } from '../components/ui';

function Dot({ on, partial }: { on: boolean; partial?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 rounded-full ${on ? (partial ? 'bg-warn' : 'bg-live') : 'border border-line-strong'}`}
    />
  );
}

/** Small header indicator: live/mock plus a dot per integration. */
export function ConnectionPill() {
  const state = useQuery((r) => r.status(), []);
  if (state.status !== 'ready') return null;
  const s = state.data;
  if (s.mode === 'mock') return <a href="#/connections" className="text-[11px] text-warn hover:underline">demo data</a>;
  if (s.mode === 'pages') {
    return (
      <a href="#/connections" className="inline-flex items-center gap-2 text-[11px] text-ink-2 hover:text-ink" title="Connections">
        <span className="inline-flex items-center gap-1"><Dot on={s.discogs.enabled} /> Discogs</span>
        <span className="inline-flex items-center gap-1"><Dot on={s.feed.enabled} /> Drops feed</span>
      </a>
    );
  }
  return (
    <a href="#/connections" className="inline-flex items-center gap-2 text-[11px] text-ink-2 hover:text-ink" title="Connections">
      <span className="inline-flex items-center gap-1"><Dot on={s.discogs.enabled} /> Discogs</span>
      <span className="inline-flex items-center gap-1"><Dot on={s.ebay.enabled} partial={s.ebay.enabled && !s.ebay.soldData} /> eBay</span>
      <span className="inline-flex items-center gap-1"><Dot on={s.monitor.enabled} /> Monitor</span>
    </a>
  );
}

const ROWS: { key: keyof Omit<ConnectionStatus, 'mode'>; name: string; unlocks: string; setup: string }[] = [
  {
    key: 'discogs',
    name: 'Discogs',
    unlocks:
      'The main evidence source: comparables (other pressings of the same album), current listings, want/have counts, and price suggestions. Discogs derives the suggestions from its sales history, and the model weights them well above asking prices. Discogs requires a token for all API access.',
    setup: 'discogs.com → Settings → Developers → Generate new token. Put it in DISCOGS_TOKEN. For price suggestions, also fill in your seller settings on Discogs (no listings needed).',
  },
  {
    key: 'ebay',
    name: 'eBay',
    unlocks:
      'Active listings for the album as (discounted) price evidence. Sold items need the Marketplace Insights API, which eBay grants on application. Set EBAY_INSIGHTS_ENABLED=true only once approved.',
    setup: 'developer.ebay.com → create an app → Production keyset. Put the App ID in EBAY_CLIENT_ID and the Cert ID in EBAY_CLIENT_SECRET.',
  },
  {
    key: 'monitor',
    name: 'Drop monitor',
    unlocks:
      'Polls the stores you enable in drop_sources.json (their public /products.json feed only), and turns new products, new variants, restocks and price changes into drops. Monitor and alert only: it never touches a cart. Status per store is on the Sources page.',
    setup:
      'Set FLIPSCORE_CONTACT_EMAIL in .env (it goes in every request\'s User-Agent). Run npm run verify-sources, read each store\'s terms, then set "enabled": true for the ones you\'re comfortable with.',
  },
  {
    key: 'feed',
    name: 'Shared drops feed',
    unlocks:
      'The drops your drop monitor finds, with their scores, shared with the web version (carsonowen.github.io) for the people you add. Only drops and their scores are shared: never your inventory, listings, tokens or settings.',
    setup:
      'Run supabase/schema.sql once in the Supabase SQL editor, set VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY and FEED_PUBLISH=true in .env, then add people with npm run feed:members -- add their@email.',
  },
  {
    key: 'storeImport',
    name: 'Store pages',
    unlocks: 'Paste a product URL to fill in price, availability, pressing size and purchase limit. Reads one page per import and never touches a cart.',
    setup: 'No setup. Works best on Shopify stores, which is most indie record shops.',
  },
];

export function ConnectionsScreen() {
  const repo = useRepository();
  const state = useQuery((r) => r.status(), []);
  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error') return <ErrorBox error={state.error} />;
  const s = state.data;
  return (
    <div className="max-w-[900px] space-y-3">
      <h1 className="text-base font-semibold">Connections</h1>
      {s.mode === 'pages' ? (
        <p className="text-ink-2">
          This is the web version: FlipScore runs inside this browser, and your data stays here. Your Discogs token is kept in this browser too; set it
          on <a href="#/setup" className="underline">Setup</a>. Drops come from the shared feed. eBay, store-page import and the drop monitor only run
          in the local version, because browsers can't reach them.
        </p>
      ) : s.mode === 'mock' ? (
        <p className="text-ink-2">
          This is the demo build: fabricated data and no network. Run the app locally (<code className="font-mono">npm run dev:live</code> in{' '}
          <code className="font-mono">apps/flipscore-beta</code>) for live data.
        </p>
      ) : (
        <p className="text-ink-2">
          Credentials live in <code className="font-mono">apps/flipscore-beta/.env</code> on the machine running the server (copy{' '}
          <code className="font-mono">.env.example</code>), never in the browser. Restart <code className="font-mono">npm run dev:live</code> after editing it.
        </p>
      )}
      {ROWS.map((row) => {
        const st = s[row.key] as { enabled: boolean; note: string; authenticated?: boolean; soldData?: boolean };
        const partial = row.key === 'discogs' ? !st.authenticated : row.key === 'ebay' ? st.enabled && !st.soldData : false;
        return (
          <Panel key={row.key} title={<span className="inline-flex items-center gap-2"><Dot on={st.enabled} partial={partial} /> {row.name}</span>}>
            <div className="space-y-1.5 p-3 text-[13px]">
              <p><span className="text-muted">Status: </span>{st.note}</p>
              <p className="text-ink-2">{row.unlocks}</p>
              {!repo.isMock && s.mode !== 'pages' && <p className="text-[12px] text-muted">Setup: {row.setup}</p>}
            </div>
          </Panel>
        );
      })}
      {s.mode === 'live' && (
        <p className="text-[11px] text-muted">
          The server binds to 127.0.0.1 and has no login. Don't expose it to the internet as-is.
        </p>
      )}
    </div>
  );
}

import { useState } from 'react';
import { useQuery, useRepository } from '../data/RepositoryContext';
import type { DiscogsMatch } from '../types';
import { Button, FormError, TextInput } from './ui';

export interface DiscogsLink {
  masterId: number | null;
  releaseId: number | null;
  label: string;
}

/**
 * Link something to Discogs: search (needs a token on the server) or paste a
 * discogs.com master/release URL (works without one).
 */
export function DiscogsLinker({ initialQuery, current, onLink }: {
  initialQuery: string;
  current: { masterId: number | null; releaseId: number | null };
  onLink: (link: DiscogsLink) => void;
}) {
  const repo = useRepository();
  const status = useQuery((r) => r.status(), []);
  const canSearch = status.status === 'ready' && status.data.discogs.authenticated;
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<DiscogsMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<DiscogsMatch[]>) => {
    setBusy(true);
    setError(null);
    try {
      setResults(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const isUrl = /discogs\.com\//i.test(query);
  const pick = (m: DiscogsMatch) =>
    onLink({ masterId: m.masterId, releaseId: m.type === 'release' ? m.id : null, label: `${m.title}${m.year ? ` (${m.year})` : ''}` });

  return (
    <div className="space-y-2">
      <div className="text-[11px] text-muted">
        {current.masterId || current.releaseId ? (
          <>
            Linked: {current.masterId && <span className="num">master {current.masterId}</span>}
            {current.masterId && current.releaseId && ' · '}
            {current.releaseId && <span className="num">release {current.releaseId}</span>}
          </>
        ) : (
          'Not linked. Comparables come from other pressings of the same album on Discogs.'
        )}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!query.trim()) return;
          void run(async () => (isUrl ? [await repo.resolveDiscogsUrl(query.trim())] : repo.searchDiscogs(query.trim())));
        }}
      >
        <TextInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={canSearch ? 'Search Discogs, or paste a discogs.com URL' : 'Paste a discogs.com/master/… or /release/… URL'}
          aria-label="Discogs search or URL"
        />
        <Button type="submit" disabled={busy || (!canSearch && !isUrl)}>
          {busy ? '…' : isUrl ? 'Look up' : 'Search'}
        </Button>
      </form>
      {!canSearch && !isUrl && (
        <p className="text-[11px] text-muted">
          Discogs search (and scoring from Discogs) needs a token on the server. You can still link now: find the album on discogs.com and paste its address.
        </p>
      )}
      <FormError error={error} />
      {results && (
        <ul className="max-h-64 divide-y divide-line overflow-auto rounded-sm border border-line">
          {results.length === 0 && <li className="px-2 py-2 text-muted">No matches.</li>}
          {results.map((m) => (
            <li key={`${m.type}-${m.id}`}>
              <button type="button" onClick={() => pick(m)} className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-row-hover">
                {m.thumb ? <img src={m.thumb} alt="" className="h-8 w-8 shrink-0 rounded-sm object-cover" referrerPolicy="no-referrer" /> : <span className="h-8 w-8 shrink-0 rounded-sm bg-panel-2" />}
                <span className="min-w-0">
                  <span className="block truncate">{m.title}</span>
                  <span className="block truncate text-[11px] text-muted">
                    {m.type} {m.id} {m.year && `· ${m.year}`} {m.label && `· ${m.label}`} {m.format && `· ${m.format}`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

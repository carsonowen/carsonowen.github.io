/**
 * Start the web version: spin up the in-browser worker (database + engine),
 * then show sign-in / the app. Loaded only by the `pages` build.
 */

import type { Root } from 'react-dom/client';
import { loadSettings } from './settings';
import { Centered, WebRoot, type Storage } from './WebShell';
import { WorkerClient } from './workerClient';

export async function boot(root: Root): Promise<void> {
  root.render(<Centered><p className="text-muted">Starting FlipScore…</p></Centered>);
  try {
    const client = new WorkerClient();
    const { storage } = await client.call<{ storage: Storage }>({ kind: 'init', settings: loadSettings() });
    root.render(<WebRoot client={client} storage={storage} />);
  } catch (e) {
    root.render(
      <Centered>
        <p className="text-neg">FlipScore couldn't start in this browser: {e instanceof Error ? e.message : String(e)}</p>
        <p className="text-ink-2">It needs a recent Chrome, Edge, Firefox or Safari. Private windows may block the storage it uses.</p>
      </Centered>,
    );
  }
}

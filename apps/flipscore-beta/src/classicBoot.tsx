/** Start the demo build (mock data) or the local-server build (live). */

import { StrictMode } from 'react';
import type { Root } from 'react-dom/client';
import App from './App';
import { createRepository } from './data/repository';
import { RepositoryProvider } from './data/RepositoryContext';

export function boot(root: Root): void {
  root.render(
    <StrictMode>
      <RepositoryProvider repository={createRepository()}>
        <App />
      </RepositoryProvider>
    </StrictMode>,
  );
}

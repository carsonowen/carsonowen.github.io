/**
 * Mounts the API inside the Vite dev server so `npm run dev:live` is the only
 * command. The server code is loaded through Vite's own module loader on first
 * request (not imported by vite.config), so it gets the same TS handling as
 * the app. Restart the dev server after changing files in server/.
 *
 * For a production build, use `npm start` (server/standalone.ts) instead of
 * `vite preview`.
 */

import type { Plugin, ViteDevServer } from 'vite';
import type { createApiHandler } from './api';

type Handler = ReturnType<typeof createApiHandler>;

export function flipscoreApi(env: Record<string, string | undefined>): Plugin {
  let handler: Promise<Handler> | null = null;
  const load = (server: ViteDevServer) =>
    (handler ??= server.ssrLoadModule('/server/api.ts').then((m) => {
      const api = m as typeof import('./api');
      return api.createApiHandler(api.createService(env, { startMonitor: true }));
    }));
  return {
    name: 'flipscore-api',
    configureServer(server) {
      // Start the API (and the drop monitor) as soon as the server is up, not on first request.
      server.httpServer?.once('listening', () => void load(server).catch(() => undefined));
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        load(server).then(
          (h) => h(req, res, next),
          (e: unknown) => {
            handler = null;
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: `API failed to start: ${e instanceof Error ? e.message : String(e)}` }));
          },
        );
      });
    },
  };
}

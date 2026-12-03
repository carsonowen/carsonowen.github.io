/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { flipscoreApi } from './server/vitePlugin.ts';

// Three builds:
//  - mock (default, `npm run dev`): fabricated data, no server, no network.
//  - live (`npm run dev:live`): runs the API inside the dev server: Discogs,
//    eBay, store pages, the drop monitor, and publishing the shared drops feed.
//  - pages (`npm run build:site`): the web version for GitHub Pages. The engine
//    runs in a Web Worker on SQLite/WebAssembly; sign-in and the drops feed
//    come from Supabase. No server, and no server secrets in the bundle.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const source = mode === 'live' ? 'live' : mode === 'pages' ? 'pages' : 'mock';
  return {
    base: './',
    plugins: [react(), tailwindcss(), ...(source === 'live' ? [flipscoreApi(env)] : [])],
    define: { 'import.meta.env.VITE_DATA_SOURCE': JSON.stringify(source) },
    server: { host: '127.0.0.1' },
    worker: { format: 'es' as const },
    // sqlite-wasm loads its .wasm next to itself; pre-bundling would break that.
    optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },

    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
      // `vitest run --mode wasm`: the same suite on the browser build's WebAssembly SQLite.
      setupFiles: mode === 'wasm' ? ['server/browser/wasmTestSetup.ts'] : [],
    },
  };
});

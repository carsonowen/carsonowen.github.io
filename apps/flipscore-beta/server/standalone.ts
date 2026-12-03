/**
 * Production-style server: serves the built app from dist/ and the API.
 *   npm run build && npm start
 * Binds to 127.0.0.1 by default. There is no auth: do not expose it publicly.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { createApiHandler, createService } from './api';

if (existsSync('.env')) process.loadEnvFile('.env');

const DIST = resolve('dist');
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

const api = createApiHandler(createService(process.env, { startMonitor: true }));

createServer((req, res) => {
  void api(req, res, () => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)).replace(/^([/\\])+/, '');
    let file = join(DIST, path);
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
    res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
    res.end(readFileSync(file));
  });
}).listen(PORT, HOST, () => console.log(`FlipScore beta on http://${HOST}:${PORT}`));

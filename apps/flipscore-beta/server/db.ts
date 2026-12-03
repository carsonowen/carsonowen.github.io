/**
 * The store on Node's built-in SQLite (node:sqlite): a file on disk, or
 * ':memory:' for tests. Everything else lives in ./store, shared with the
 * browser build.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store as CoreStore, type SqlDb } from './store';

export * from './store';

/**
 * Tests only (`npm run test:wasm`): in-memory stores use the WebAssembly
 * SQLite the browser build runs on, so the whole suite checks it too.
 */
const testSqlDb = (globalThis as { __FLIPSCORE_TEST_SQLDB__?: () => SqlDb }).__FLIPSCORE_TEST_SQLDB__;

export class Store extends CoreStore {
  constructor(path: string) {
    if (path === ':memory:' && testSqlDb) {
      super(testSqlDb());
      return;
    }
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode = WAL;');
    super(db);
  }
}

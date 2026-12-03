/**
 * SqlDb on SQLite compiled to WebAssembly (@sqlite.org/sqlite-wasm), so the
 * store, its triggers and every query run unchanged in the browser.
 *
 * Takes the library's oo1 database object (structurally, so this file doesn't
 * import the library and can be tested on Node with an in-memory database).
 */

import type { SqlDb, SqlValue } from '../store';

export interface Oo1Db {
  exec(sql: string): unknown;
  changes(): number;
}
type ExecOpts = { sql: string; bind?: readonly SqlValue[]; rowMode?: 'object'; returnValue?: 'resultRows' };

export function wasmSqlDb(oo1: Oo1Db): SqlDb {
  // The library overloads exec(); this is the object form.
  const db = oo1 as unknown as { exec(opts: ExecOpts | string): unknown; changes(): number };
  const rows = (sql: string, params: readonly SqlValue[]) =>
    db.exec({ sql, bind: params.length ? params : undefined, rowMode: 'object', returnValue: 'resultRows' }) as Record<string, unknown>[];
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    prepare: (sql) => ({
      run: (...params) => {
        db.exec({ sql, bind: params.length ? params : undefined });
        return { changes: db.changes() };
      },
      get: (...params) => rows(sql, params)[0],
      all: (...params) => rows(sql, params),
    }),
  };
}

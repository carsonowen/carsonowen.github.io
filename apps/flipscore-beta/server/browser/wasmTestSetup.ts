/**
 * Vitest setup for `npm run test:wasm`: every in-memory Store gets a fresh
 * WebAssembly SQLite database instead of node:sqlite (see server/db.ts).
 */
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { wasmSqlDb } from './wasmDb';

const sqlite3 = await sqlite3InitModule();
(globalThis as Record<string, unknown>).__FLIPSCORE_TEST_SQLDB__ = () => wasmSqlDb(new sqlite3.oo1.DB(':memory:'));

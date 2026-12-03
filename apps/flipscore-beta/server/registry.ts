/**
 * drop_sources.json on disk. Re-read whenever the file changes, so enabling a
 * source by hand takes effect without a restart. A broken edit keeps the last
 * good version and reports the error.
 */

import { readFileSync, statSync } from 'node:fs';
import { parseSourceRegistry } from '../src/lib/sources';
import type { DropSource } from '../src/types';

export class RegistryFile {
  private cache: { mtimeMs: number; sources: readonly DropSource[] } | null = null;
  error: string | null = null;

  constructor(readonly path: string) {}

  get(): readonly DropSource[] {
    try {
      const { mtimeMs } = statSync(this.path);
      if (this.cache?.mtimeMs === mtimeMs) return this.cache.sources;
      const sources = parseSourceRegistry(JSON.parse(readFileSync(this.path, 'utf8')));
      this.cache = { mtimeMs, sources };
      this.error = null;
      return sources;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      return this.cache?.sources ?? [];
    }
  }
}

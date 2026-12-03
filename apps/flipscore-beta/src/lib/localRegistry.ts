/**
 * Your drop_sources.json, if this copy has one. It's kept out of the public
 * repo (it's your list of stores), so builds and tests must work without it.
 * The server reads it from disk at runtime instead (server/registry.ts).
 */

const found = import.meta.glob('../../drop_sources.json', { eager: true, import: 'default' }) as Record<string, unknown>;

export const localRegistryJson: unknown = Object.values(found)[0] ?? null;

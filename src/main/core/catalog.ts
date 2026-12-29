import type { DatabaseSync } from 'node:sqlite';
import semver from 'semver';
import {
  catalogId,
  publicRange,
  validDefinition,
  type CatalogPackage,
  type CatalogShard,
} from '../../shared/catalog.js';
import { validPackage } from '../../shared/reach.js';
import { validReviewPath } from '../../shared/review.js';

export function describeCatalog(db: DatabaseSync, id: string, read: (path: string) => string): CatalogShard {
  if (!catalogId(id))
    throw new Error(
      'Choose a short repository identifier using letters, numbers, dots, underscores or hyphens.',
    );
  const summary = JSON.parse(String(db.prepare('SELECT summary FROM metadata').get()?.summary));
  const shard: CatalogShard = {
    format: 1,
    id,
    created: Date.now(),
    files: summary.files,
    symbols: summary.symbols,
    partial: !!summary.warnings?.length,
    packages: [],
    definitions: [],
  };
  // The on-disk index supplies all membership. No arbitrary path from a
  // manifest can open another file. Limit total parsing as well as row count.
  const rows = db
    .prepare(
      "SELECT path,bytes FROM files WHERE path='package.json' OR path GLOB '*/package.json' ORDER BY path LIMIT 1001",
    )
    .all();
  let bytes = 0,
    edges = 0,
    remaining = 950000;
  for (const { path, bytes: size } of rows) {
    if (
      !validReviewPath(path) ||
      path.length > 512 ||
      Number(size) > 131072 ||
      (bytes += Number(size)) > 8 * 1024 * 1024 ||
      shard.packages.length === 1000
    ) {
      shard.partial = true;
      continue;
    }
    try {
      const raw = JSON.parse(read(path));
      if (!validPackage(raw?.name)) continue;
      const pkg: CatalogPackage = {
        name: raw.name,
        version: typeof raw.version === 'string' ? (semver.valid(raw.version) ?? '') : '',
        path,
        requires: [],
      };
      const seen = new Set<string>();
      for (const table of [
        // npm lets optional dependencies override a duplicate runtime range.
        raw.optionalDependencies,
        raw.dependencies,
        raw.peerDependencies,
        raw.devDependencies,
      ]) {
        if (!table || typeof table !== 'object' || Array.isArray(table)) continue;
        for (const [name, range] of Object.entries(table)) {
          if (!validPackage(name) || seen.has(name)) continue;
          if (edges >= 10000) {
            shard.partial = true;
            break;
          }
          edges++;
          seen.add(name);
          pkg.requires.push({ name, range: publicRange(range) });
        }
      }
      remaining -= Buffer.byteLength(JSON.stringify(pkg)) + 1;
      if (remaining < 0) {
        shard.partial = true;
        break;
      }
      shard.packages.push(pkg);
    } catch {
      shard.partial = true;
    }
  }
  if (rows.length > 1000) shard.partial = true;
  for (const row of db.prepare('SELECT path,name,line FROM symbols ORDER BY id LIMIT 4000').iterate()) {
    const definition = { path: String(row.path), name: String(row.name), line: Number(row.line) };
    if (!validDefinition(definition)) continue;
    remaining -= Buffer.byteLength(JSON.stringify(definition)) + 1;
    if (remaining < 0) break;
    shard.definitions.push(definition);
  }
  return shard;
}

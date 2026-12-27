import { opendirSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { readText, signature } from './core/files.js';
import { validateShard, type CatalogShard } from '../shared/catalog.js';

export function readCatalog(dir: string): CatalogShard[] {
  const root = realpathSync.native(dir);
  const shards: CatalogShard[] = [];
  const ids = new Set<string>();
  let bytes = 0,
    entries = 0,
    definitions = 0,
    packages = 0,
    edges = 0;
  const tooBig = 'Catalog exceeds the import budget. Split it into smaller folders.';
  const stream = opendirSync(root);
  try {
    for (let file = stream.readSync(); file; file = stream.readSync()) {
      if (++entries > 5000) throw new Error(tooBig);
      if (!file.name.endsWith('.ygg.json')) continue;
      const stat = lstatSync(join(root, file.name));
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('Only ordinary catalog files are supported.');
      if (shards.length >= 500 || (bytes += stat.size) > 32 * 1024 * 1024) throw new Error(tooBig);
      const shard = validateShard(JSON.parse(readText(root, file.name, signature(stat))));
      if (ids.has(shard.id))
        throw new Error('Duplicate repository identifier. Keep one snapshot per project.');
      ids.add(shard.id);
      if (
        (definitions += shard.definitions.length) > 120000 ||
        (packages += shard.packages.length) > 10000 ||
        (edges += shard.packages.reduce((n, p) => n + p.requires.length, 0)) > 60000
      )
        throw new Error(tooBig);
      shards.push(shard);
    }
  } finally {
    stream.closeSync();
  }
  if (!shards.length)
    throw new Error('No .ygg.json files in this folder. Export catalog files with the CLI first.');
  return shards.sort((a, b) => a.id.localeCompare(b.id));
}

import type { DatabaseSync } from 'node:sqlite';
import type { ReachQuery, ReachResult, ImportSite } from '../../shared/reach.js';

// Start with all literal package import sites at once. A breadth-first walk
// then keeps just one shortest explanation per file, even for cycles.
export function reach(db: DatabaseSync, { seed, entry }: ReachQuery): ReachResult {
  const sites: ImportSite[] = [];
  const seen = new Set<string>();
  let remaining = 4000,
    partial = false;
  const cap = 256;
  function add(rows: Record<string, unknown>[], via: string, depth: number) {
    for (const row of rows) {
      if (remaining-- <= 0) {
        partial = true;
        return;
      }
      const path = String(row.src);
      if (seen.has(path)) continue;
      if (sites.length === cap) {
        partial = true;
        return;
      }
      seen.add(path);
      sites.push({ path, line: Number(row.line), via, depth });
    }
  }
  const incoming = db.prepare('SELECT src,line FROM dependencies WHERE target=? ORDER BY src LIMIT ?');
  if ('path' in seed) {
    if (!db.prepare('SELECT 1 FROM files WHERE path=?').get(seed.path))
      throw new Error('Choose an indexed file.');
    seen.add(seed.path);
    add(incoming.all(seed.path, remaining + 1), seed.path, 1);
  } else {
    const direct = db.prepare(`SELECT d.src,d.line FROM dependencies d JOIN files f ON d.src=f.path
      WHERE d.target IS NULL AND d.specifier=? AND f.language IN ('JavaScript','TypeScript')
      ORDER BY d.src,d.line LIMIT ?`);
    add(direct.all(seed.name, remaining + 1), seed.name, 1);
  }
  for (let i = 0; i < sites.length && !partial; i++) {
    const site = sites[i];
    add(incoming.all(site.path, remaining + 1), site.path, site.depth + 1);
  }
  return { sites, partial, entryReached: !!entry && seen.has(entry) };
}

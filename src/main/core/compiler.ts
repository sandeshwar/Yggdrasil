import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { version } from 'typescript';
import type { KnowledgeIndex } from '../../shared/knowledge.js';
import type { ScriptBindings } from '../../shared/knowledge/bind.js';

// Cache only compiler facts. Imports and plugin definitions are always merged
// from the current index and a caller's root/line selection never goes on disk.
const format = 'semantic-v1';
const limit = 1024 * 1024;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

export function compilerCache(db: DatabaseSync): NonNullable<KnowledgeIndex['cacheCompiler']> {
  return (files, sources, compute) => {
    // knowledge() first rereads the entire selected scope with stamp checks.
    // Include resolution decisions so a changed alias config invalidates facts
    // even if both old and new targets are present in the same source set.
    const scope = hash(JSON.stringify([...sources.keys()]));
    const digest = createHash('sha256').update(JSON.stringify([format, version, files.size]));
    for (const [path, body] of sources)
      digest.update(JSON.stringify([path, hash(body), files.get(path)?.imports]));
    const key = digest.digest('hex');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS compiler_cache(
        scope TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, checksum TEXT NOT NULL, payload TEXT NOT NULL
      )`);
      const row = db
        .prepare(
          `SELECT checksum,payload FROM compiler_cache
         WHERE scope=? AND fingerprint=? AND length(CAST(payload AS BLOB))<=?`,
        )
        .get(scope, key, limit);
      if (row && typeof row.payload === 'string' && hash(row.payload) === row.checksum) {
        const result = JSON.parse(row.payload) as ScriptBindings;
        const compiler = result.compiler;
        if (
          compiler?.version === version &&
          compiler.files === sources.size &&
          result.nodes.length <= 1800 &&
          result.edges.length + result.unresolved.length <= 4400
        ) {
          const ids = new Set([...sources.keys()].map((p) => 'f:' + p));
          for (const node of result.nodes) ids.add(node.id);
          const located = ({ path, line }: { path: string; line: number }) =>
            sources.has(path) && Number.isSafeInteger(line) && line >= 1 && line <= files.get(path)!.lines;
          if (
            result.nodes.every(located) &&
            result.edges.every((edge) => located(edge) && ids.has(edge.from) && ids.has(edge.to)) &&
            result.unresolved.every((site) => located(site) && ids.has(site.from))
          ) {
            compiler.cache = 'reused';
            return result;
          }
        }
      }
    } catch {
      // The compiler can still run when the optional cache is unavailable.
    }
    const result = compute();
    if (!result?.compiler) return result;
    const payload = JSON.stringify(result);
    if (Buffer.byteLength(payload) > limit) return result;
    try {
      db.exec('SAVEPOINT persist_compiler');
      db.prepare(
        'INSERT OR REPLACE INTO compiler_cache(scope,fingerprint,checksum,payload) VALUES(?,?,?,?)',
      ).run(scope, key, hash(payload), payload);
      db.exec(`DELETE FROM compiler_cache WHERE rowid NOT IN
        (SELECT rowid FROM compiler_cache ORDER BY rowid DESC LIMIT 16);
        RELEASE persist_compiler`);
      result.compiler.cache = 'stored';
    } catch {
      if (db.isTransaction) db.exec('ROLLBACK TO persist_compiler; RELEASE persist_compiler');
    }
    return result;
  };
}

export function clearCompilerCache(db: DatabaseSync) {
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='compiler_cache'").get())
      db.exec('DELETE FROM compiler_cache');
  } catch {
    // Cleanup failure must not undo an index refresh. Readers still require
    // fresh membership, source stamps, content hashes and resolution matches.
  }
}

import type { DatabaseSync } from 'node:sqlite';
import type { Hit, SearchMode } from '../../shared/platform.js';
import { literalPattern } from '../../shared/search.js';
import { readText } from './files.js';

function phrase(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}

/** Literal case-insensitive substring search. Never forward user query syntax to FTS. */
export function search(
  db: DatabaseSync,
  root: string,
  mode: SearchMode,
  query: string,
  limit: number,
  dir = '',
  onIncomplete?: (path: string) => void,
  allowRead?: (bytes: number, path: string) => boolean,
): Hit[] {
  if (query.length > 256 || /[\r\n\0]/.test(query)) throw new Error('Search one line up to 256 characters.');
  const trigram = [...query].length >= 3;
  if (!limit) return [];
  const range = dir ? [dir + '/', dir + '0'] : [];
  if (mode === 'text') {
    if (!trigram) return [];
    const hits: Hit[] = [];
    const matches = db.prepare(`
      SELECT f.path, f.stamp, f.bytes FROM file_index AS hits
      JOIN files AS f ON f.id=hits.rowid
      WHERE hits.body MATCH ? ${dir ? 'AND f.path>=? AND f.path<?' : ''} ORDER BY hits.rowid
    `);
    // Contentless FTS retains tokens. Verify lines against the same file version
    // and avoid loading every candidate or storing a second raw repository copy.
    const needle = literalPattern(query);
    for (const row of matches.iterate(phrase(query), ...range)) {
      const file = String(row.path);
      // Check scope and charge even a failed verification before opening the source.
      if (allowRead && !allowRead(Number(row.bytes), file)) continue;
      let source: string;
      try {
        source = readText(root, file, String(row.stamp));
      } catch {
        onIncomplete?.(file);
        continue;
      }
      let line = 0;
      for (const match of source.matchAll(/[^\r\n]*(?:\r\n|[\n\r]|$)/g)) {
        line++;
        const text = match[0];
        const offset = text.search(needle);
        if (offset === -1) continue;
        const left = Math.max(offset - 80, 0);
        const label = text.slice(left, offset + query.length + 100).trim();
        hits.push({ path: file, line, label, kind: 'text' });
        if (hits.length === limit) return hits;
      }
    }
    return hits;
  }
  const files = mode === 'files';
  const field = files ? 'path' : 'name';
  const table = files ? 'files' : 'symbols';
  const fts = files ? 'file_index' : 'symbol_index';
  const projection = files
    ? 'path, 1 AS line, path AS label, language AS kind'
    : 'path, line, name AS label, kind';
  // SQLite lower() is ASCII-only. Keep its fast path for ASCII rows and
  // use the browser's case folding for other short substring searches.
  const folded = `CASE WHEN ${field} GLOB '*[^ -~]*' THEN unicode_lower(${field}) ELSE lower(${field}) END`;
  const tieBreak = files ? '' : ', CASE WHEN name = ? THEN symbol_path_rank(path) ELSE 0 END, path, line';
  const sql = query
    ? `SELECT ${projection} FROM ${table}
      WHERE ${trigram ? `id IN (SELECT rowid FROM ${fts} WHERE ${field} MATCH ?)` : `instr(${folded},?) > 0`}
      ${dir ? 'AND path>=? AND path<?' : ''}
      ORDER BY ${field} = ? DESC, length(${field}), ${field}${tieBreak} LIMIT ?`
    : `SELECT ${projection} FROM ${table} ${dir ? 'WHERE path>=? AND path<?' : ''} LIMIT ?`;
  const params = query ? [trigram ? phrase(query) : query.toLowerCase(), ...range, query] : range;
  if (query && !files) params.push(query);
  const rows = db.prepare(sql).all(...params, limit);
  return rows.map((row) => ({
    path: String(row.path),
    line: Number(row.line),
    label: String(row.label),
    kind: String(row.kind),
  }));
}

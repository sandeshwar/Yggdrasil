import type { DatabaseSync } from 'node:sqlite';
import type { Hit, SearchMode } from '../../shared/platform.js';
import { type IncompleteSearch, literalPattern } from '../../shared/search.js';
import { readText } from './files.js';

function phrase(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}

// FTS5 uses Unicode 6.1. Keep ASCII on its native fast path. Newer case
// pairs (e.g. Georgian Mtavruli) need both spellings in the candidate query.
function spellings(char: string) {
  if (char.charCodeAt(0) < 128) return [char];
  const literal = literalPattern(char);
  const forms = new Set([char, char.toLowerCase(), char.toUpperCase()]);
  // Historic Cyrillic variants and simple folds with multi-letter uppercase
  // mappings cannot be recovered by just converting the other case.
  for (const variant of 'ᲀᲁᲂᲃᲄᲅᲆᲇᲈΐΐΰΰﬅﬆ') if (literal.test(variant)) forms.add(variant);
  return [...forms].filter((form) => [...form].length === 1 && literal.test(form));
}

function candidates(query: string) {
  if (/^[\x00-\x7f]+$/.test(query)) return { match: phrase(query), split: false };
  const letters = Array.from(query, spellings);
  // At most three variable characters per phrase, independent of query
  // length. Overlap the final phrase if it would be shorter than a trigram.
  // MATCH intersects the groups and returns a candidate row only once.
  const groups = new Set<string>();
  let end = 0;
  let split = false;
  while (end < letters.length) {
    let variants = [''];
    let variable = 0;
    end = Math.min(end, letters.length - 3);
    while (end < letters.length) {
      const forms = letters[end];
      if (forms.length > 1 && ++variable > 3) {
        split = true;
        break;
      }
      variants = variants.flatMap((prefix) => forms.map((form) => prefix + form));
      end++;
    }
    groups.add('(' + variants.map(phrase).join(' OR ') + ')');
  }
  return { match: [...groups].join(' AND '), split };
}

/** Literal case-insensitive substring search. Never forward user query syntax to FTS. */
export function search(
  db: DatabaseSync,
  root: string,
  mode: SearchMode,
  query: string,
  limit: number,
  dir = '',
  onIncomplete?: IncompleteSearch,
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
    const { match, split } = candidates(query);
    // Split phrases can occur separately in many files. Bound the extra
    // verification work even when the caller supplies no source budget.
    let remaining = limit + 512;
    for (const row of matches.iterate(match, ...range)) {
      const file = String(row.path);
      if (split && --remaining < 0) {
        onIncomplete?.(file, 'limit');
        break;
      }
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
  const ascii = !/[^\x00-\x7f]/.test(query);
  const filters: string[] = [];
  const params: string[] = [];
  if (trigram) {
    filters.push(`id IN (SELECT rowid FROM ${fts} WHERE ${field} MATCH ?)`);
    params.push(candidates(query).match);
  }
  if (query && (!trigram || !ascii)) {
    if (ascii) {
      filters.push(
        `CASE WHEN ${field} GLOB '*[^ -~]*' THEN literal_match(${field},?) ELSE instr(lower(${field}),?) END`,
      );
      params.push(query, query.toLowerCase());
    } else {
      filters.push(`literal_match(${field},?)`);
      params.push(query);
    }
  }
  if (dir) {
    filters.push('path>=? AND path<?');
    params.push(...range);
  }
  let sql = `SELECT ${projection} FROM ${table}`;
  if (filters.length) sql += ' WHERE ' + filters.join(' AND ');
  if (query) {
    sql += ` ORDER BY ${field} = ? DESC, length(${field}), ${field}`;
    params.push(query);
    if (!files) {
      sql += ', CASE WHEN name = ? THEN symbol_path_rank(path) ELSE 0 END, path, line';
      params.push(query);
    }
  }
  sql += ' LIMIT ?';
  const rows = db.prepare(sql).all(...params, limit);
  return rows.map((row) => ({
    path: String(row.path),
    line: Number(row.line),
    label: String(row.label),
    kind: String(row.kind),
  }));
}

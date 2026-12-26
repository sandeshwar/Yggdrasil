import type { DatabaseSync } from 'node:sqlite';
import { buildArchitecture } from '../../shared/architecture.js';

// All SQL fragments come from this file. Directory names remain bound values.
// A slash followed by its next Unicode code point ('0') gives a half-open
// binary range that uses path indexes without LIKE wildcard semantics.
function child(field: 'path' | 'src' | 'target', start: number) {
  return `substr(${field}, 1, ${start - 2} + instr(substr(${field}, ${start}) || '/', '/'))`;
}

export function architecture(db: DatabaseSync, dir: string, limit: number) {
  const prefix = dir ? dir + '/' : '';
  const start = [...prefix].length + 1; // SQLite substr counts code points from one.
  const end = dir + '0';
  function* members() {
    const query = db.prepare(`
      SELECT ${child('path', start)} AS node,
             CASE WHEN parent=? THEN language ELSE 'Folder' END AS language,
             count(*) AS files
      FROM files ${dir ? 'WHERE path>=? AND path<?' : ''}
      GROUP BY node
    `);
    for (const row of query.iterate(dir, ...(dir ? [prefix, end] : []))) {
      yield { path: String(row.node), language: String(row.language), count: Number(row.files) };
    }
  }
  function* links() {
    const query = db.prepare(`
      SELECT ${child('src', start)} AS a, ${child('target', start)} AS b, count(*) AS weight
      FROM dependencies WHERE target IS NOT NULL
      ${dir ? 'AND src>=? AND src<? AND target>=? AND target<?' : ''}
      GROUP BY a,b HAVING a<>b
    `);
    for (const row of query.iterate(...(dir ? [prefix, end, prefix, end] : []))) {
      yield { from: String(row.a), to: String(row.b), weight: Number(row.weight) };
    }
  }
  return buildArchitecture(dir, limit, members(), links());
}

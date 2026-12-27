import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { readText } from './files.js';
import {
  memoryLimit,
  isRecall,
  redactCase,
  caseNoteLimit,
  type MemoryEntry,
  type RecallQuery,
} from '../../shared/recall.js';
import type { Reference } from '../../shared/assistant.js';

// User-authored notes have their own table. Rebuilding extracted facts must
// not erase them or turn an old citation into a reference to different code.
export function recall(db: DatabaseSync, q: RecallQuery): MemoryEntry[] {
  if (!isRecall(q)) throw new Error('Invalid memory request.');
  const table = q.scope === 'cases' ? 'auri_cases' : 'auri_memory';
  const meta =
    q.generation !== undefined ? db.prepare('SELECT root, summary FROM metadata').get() : undefined;
  if (
    q.generation !== undefined &&
    (!meta?.summary || JSON.parse(String(meta.summary)).updated !== q.generation)
  )
    throw new Error('The index changed. Reopen the investigation and review current source.');
  db.exec(
    'CREATE TABLE IF NOT EXISTS ' +
      table +
      '(id TEXT PRIMARY KEY, created INTEGER NOT NULL, title TEXT NOT NULL, note TEXT NOT NULL, refs TEXT NOT NULL)',
  );
  const lookup = db.prepare('SELECT stamp, lines FROM files WHERE path=?');
  if (q.action === 'save') {
    const refs = q.draft.refs.map(({ path, line }) => {
      const row = lookup.get(path);
      if (!row || Number(row.lines) < line) throw new Error('Select an indexed file and line.');
      if (meta) {
        try {
          readText(String(meta.root), path, String(row.stamp));
        } catch {
          throw new Error('A referenced file changed. Refresh the index and investigate again.');
        }
      }
      return { path, line, stamp: row.stamp };
    });
    const result = db
      .prepare('INSERT INTO ' + table + ' SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM ' + table + ') < ?')
      .run(
        randomUUID(),
        Date.now(),
        q.scope === 'cases' ? redactCase(q.draft.title).slice(0, 140) : q.draft.title.trim(),
        q.scope === 'cases' ? redactCase(q.draft.note).slice(0, caseNoteLimit) : q.draft.note.trim(),
        JSON.stringify(refs),
        memoryLimit,
      );
    if (!result.changes) throw new Error('Remove an older entry first. The limit is ' + memoryLimit + '.');
  } else if (q.action === 'delete') db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(q.id);

  return db
    .prepare('SELECT * FROM ' + table + ' ORDER BY created DESC,rowid DESC LIMIT ?')
    .all(memoryLimit)
    .map((row) => {
      const refs = JSON.parse(String(row.refs)) as (Reference & { stamp: string })[];
      return {
        id: String(row.id),
        time: Number(row.created),
        title: String(row.title),
        note: String(row.note),
        refs: refs.map(({ path, line, stamp }) => {
          const current = lookup.get(path);
          return {
            path,
            line,
            state: !current ? 'missing' : current.stamp === stamp ? 'current' : 'changed',
          };
        }),
      };
    });
}

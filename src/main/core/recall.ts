import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { memoryLimit, isRecall, type MemoryEntry, type RecallQuery } from '../../shared/recall.js';
import type { Reference } from '../../shared/assistant.js';

// User-authored notes have their own table. Rebuilding extracted facts must
// not erase them or turn an old citation into a reference to different code.
export function recall(db: DatabaseSync, q: RecallQuery): MemoryEntry[] {
  if (!isRecall(q)) throw new Error('Invalid memory request.');
  db.exec(
    'CREATE TABLE IF NOT EXISTS auri_memory(id TEXT PRIMARY KEY, created INTEGER NOT NULL, title TEXT NOT NULL, note TEXT NOT NULL, refs TEXT NOT NULL)',
  );
  const lookup = db.prepare('SELECT stamp, lines FROM files WHERE path=?');
  if (q.action === 'save') {
    const refs = q.draft.refs.map(({ path, line }) => {
      const row = lookup.get(path);
      if (!row || Number(row.lines) < line) throw new Error('Select an indexed file and line.');
      return { path, line, stamp: row.stamp };
    });
    const result = db
      .prepare('INSERT INTO auri_memory SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM auri_memory) < ?')
      .run(
        randomUUID(),
        Date.now(),
        q.draft.title.trim(),
        q.draft.note.trim(),
        JSON.stringify(refs),
        memoryLimit,
      );
    if (!result.changes) throw new Error('Remove an older memory first. The limit is ' + memoryLimit + '.');
  } else if (q.action === 'delete') db.prepare('DELETE FROM auri_memory WHERE id=?').run(q.id);

  return db
    .prepare('SELECT * FROM auri_memory ORDER BY created DESC,rowid DESC LIMIT ?')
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

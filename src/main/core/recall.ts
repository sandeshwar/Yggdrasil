import { protect, reveal, type ProfileKey } from '../protection.js';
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

type Fields = { title: string; note: string; refs: string };
const keyError = 'Unlock your original profile to use saved Auri notes.';
const context = (root: string, table: string, id: string, created: number) =>
  JSON.stringify(['auri', root, table, id, created]);
const lockedFields = (key: ProfileKey, scope: string, value: Fields): Fields => ({
  title: '',
  note: protect(key, scope, JSON.stringify(value)),
  refs: '[]',
});

// Upgrade both tables atomically on the first OS-backed open. An encrypted
// marker distinguishes an empty secured database from a legacy one.
export function protectNotes(db: DatabaseSync, root: string, key: ProfileKey): ProfileKey {
  try {
    const marker = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='auri_key'").get();
    if (marker) {
      if (
        reveal(key, 'auri:' + root, String(db.prepare('SELECT proof FROM auri_key').get()?.proof)) !== 'ready'
      )
        return 'locked';
      return key;
    }
    if (!key || key === 'locked') return key;
    db.exec('PRAGMA secure_delete=ON;BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE auri_key(proof TEXT NOT NULL)');
      db.prepare('INSERT INTO auri_key VALUES(?)').run(protect(key, 'auri:' + root, 'ready'));
      for (const table of ['auri_cases', 'auri_memory']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) continue;
        const rows = db.prepare('SELECT * FROM ' + table + ' LIMIT ?').all(memoryLimit + 1);
        if (rows.length > memoryLimit) throw new Error(keyError);
        const update = db.prepare('UPDATE ' + table + ' SET title=?,note=?,refs=? WHERE id=?');
        for (const row of rows) {
          const fields = lockedFields(key, context(root, table, String(row.id), Number(row.created)), {
            title: String(row.title),
            note: String(row.note),
            refs: String(row.refs),
          });
          update.run(fields.title, fields.note, fields.refs, String(row.id));
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    return key;
  } catch {
    return 'locked';
  }
}
// User-authored notes have their own table. Rebuilding extracted facts must
// not erase them or turn an old citation into a reference to different code.
export function recall(db: DatabaseSync, q: RecallQuery, key?: ProfileKey): MemoryEntry[] {
  if (key === 'locked') throw new Error(keyError);
  const root = key ? String(db.prepare('SELECT root FROM metadata').get()?.root) : '';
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
    const id = randomUUID(),
      created = Date.now();
    const plain = {
      title: q.scope === 'cases' ? redactCase(q.draft.title).slice(0, 140) : q.draft.title.trim(),
      note: q.scope === 'cases' ? redactCase(q.draft.note).slice(0, caseNoteLimit) : q.draft.note.trim(),
      refs: JSON.stringify(refs),
    };
    const values = key ? lockedFields(key, context(root, table, id, created), plain) : plain;
    const result = db
      .prepare('INSERT INTO ' + table + ' SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM ' + table + ') < ?')
      .run(id, created, values.title, values.note, values.refs, memoryLimit);
    if (!result.changes) throw new Error('Remove an older entry first. The limit is ' + memoryLimit + '.');
  } else if (q.action === 'delete') db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(q.id);

  return db
    .prepare('SELECT * FROM ' + table + ' ORDER BY created DESC,rowid DESC LIMIT ?')
    .all(memoryLimit)
    .map((row) => {
      const value = key
        ? (JSON.parse(
            reveal(key, context(root, table, String(row.id), Number(row.created)), String(row.note)),
          ) as Fields)
        : row;
      const refs = JSON.parse(String(value.refs)) as (Reference & { stamp: string })[];
      return {
        id: String(row.id),
        time: Number(row.created),
        title: String(value.title),
        note: String(value.note),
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

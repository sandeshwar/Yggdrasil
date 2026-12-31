import type { DatabaseSync } from 'node:sqlite';
import type { VectorStore, Vectors } from '../../shared/meaning.js';
import { PASSAGE_VERSION } from '../../shared/passages.js';

const blockBytes = 256;

/**
 * Keep vectors between runs, so only changed files are read again. The scan
 * removes the rows of a file with its other facts. source separates vectors of
 * whole files from those of names, which need no permission to read the text.
 */
export function embeddingStore(db: DatabaseSync, source: boolean): VectorStore {
  return {
    *load() {
      const rows = db
        .prepare(
          `SELECT e.path,e.passages,e.vectors FROM embeddings AS e
           JOIN files AS f ON f.path=e.path AND f.stamp=e.stamp WHERE e.source=? AND e.version=?`,
        )
        .iterate(Number(source), PASSAGE_VERSION);
      for (const row of rows) {
        const facts = JSON.parse(String(row.passages)) as Pick<Vectors, 'passages'>;
        const bytes = row.vectors as Uint8Array;
        if (bytes.length !== facts.passages.length * blockBytes) continue;
        yield [String(row.path), { ...facts, data: new Int8Array(bytes.slice().buffer) }];
      }
    },
    save(entries) {
      // Another process may be indexing. A lost row is only computed again.
      try {
        db.exec('PRAGMA busy_timeout=100; SAVEPOINT persist_embeddings');
        const insert = db.prepare(
          `INSERT OR REPLACE INTO embeddings(path,source,stamp,version,passages,vectors)
           SELECT path,?,stamp,?,?,? FROM files WHERE path=? AND stamp=?`,
        );
        for (const [path, { data, passages, stamp }] of entries)
          insert.run(
            Number(source),
            PASSAGE_VERSION,
            JSON.stringify({ passages }),
            new Uint8Array(data.buffer, data.byteOffset, data.length),
            path,
            stamp ?? '',
          );
        db.exec('RELEASE persist_embeddings');
      } catch {
        if (db.isTransaction) db.exec('ROLLBACK TO persist_embeddings; RELEASE persist_embeddings');
      } finally {
        db.exec('PRAGMA busy_timeout=3000');
      }
    },
  };
}

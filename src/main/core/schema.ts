import { DatabaseSync } from 'node:sqlite';
import { LANGUAGE_VERSION } from '../languages/index.js';

// Any change to the extraction rules or database layout needs a new generation.
// Reject unrelated databases instead of overwriting them on schema changes.
const VERSION = 4;

export function initialize(db: DatabaseSync, root: string): void {
  db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA cache_size=-32768;');
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get();
    if (existing) {
      const ours = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='metadata'").get();
      if (!ours || db.prepare('SELECT root FROM metadata').get()?.root !== root) {
        throw new Error('This index belongs to another workspace.');
      }
    }
    if (!existing || db.prepare('PRAGMA user_version').get()?.user_version !== VERSION) {
      db.exec(`
        DROP TABLE IF EXISTS file_index;
        DROP TABLE IF EXISTS symbol_index;
        DROP TABLE IF EXISTS files;
        DROP TABLE IF EXISTS symbols;
        DROP TABLE IF EXISTS dependencies;
        DROP TABLE IF EXISTS folders;
        DROP TABLE IF EXISTS metadata;
        DROP TABLE IF EXISTS embeddings;
        CREATE TABLE metadata (root TEXT, version TEXT, summary TEXT, css_omissions TEXT);
        CREATE TABLE files (
          id INTEGER PRIMARY KEY,
          path TEXT NOT NULL UNIQUE,
          parent TEXT NOT NULL,
          stamp TEXT NOT NULL,
          language TEXT NOT NULL,
          lines INTEGER NOT NULL,
          bytes INTEGER NOT NULL,
          complete INTEGER NOT NULL,
          -- Declaration-level uses as JSON. NULL if the language has none.
          usage TEXT
        );
        CREATE INDEX by_folder ON files(parent, path);
        CREATE TABLE folders(path TEXT PRIMARY KEY, parent TEXT NOT NULL) WITHOUT ROWID;
        CREATE INDEX children ON folders(parent, path);
        CREATE TABLE symbols (
          id INTEGER PRIMARY KEY,
          path TEXT NOT NULL,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          line INTEGER NOT NULL
        );
        CREATE INDEX symbols_by_file ON symbols(path,line);
        CREATE TABLE dependencies (
          src TEXT NOT NULL,
          specifier TEXT NOT NULL,
          member TEXT,
          type_only INTEGER NOT NULL DEFAULT 0,
          line INTEGER NOT NULL,
          target TEXT,
          -- Names bound from the target as JSON. NULL if unknown.
          names TEXT,
          -- Refers to this workspace but leads to no indexed file.
          missing INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX outgoing ON dependencies(src,target);
        CREATE INDEX incoming ON dependencies(target,src) WHERE target IS NOT NULL;
        CREATE INDEX unresolved ON dependencies(src,line) WHERE missing=1;

        -- FTS rowids refer to files and symbols. The original source text stays on disk.
        CREATE VIRTUAL TABLE file_index USING fts5(
          path, body, tokenize='trigram', content='', contentless_delete=1
        );
        CREATE VIRTUAL TABLE symbol_index USING fts5(
          name, tokenize='trigram', content='', contentless_delete=1
        );
        PRAGMA user_version=${VERSION};
      `);
      db.prepare('INSERT INTO metadata(root,version) VALUES(?,?)').run(root, LANGUAGE_VERSION);
    } else if (!db.prepare("SELECT 1 FROM pragma_table_info('metadata') WHERE name='css_omissions'").get()) {
      // Existing caches have unknown CSS coverage until the next discovery.
      db.exec('ALTER TABLE metadata ADD COLUMN css_omissions TEXT');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS embeddings (
      path TEXT NOT NULL, source INTEGER NOT NULL, stamp TEXT NOT NULL, version TEXT NOT NULL,
      passages TEXT NOT NULL, vectors BLOB NOT NULL, PRIMARY KEY(path,source)
    )`);
    db.exec(
      'CREATE INDEX IF NOT EXISTS package_consumers ON dependencies(specifier,src,line) WHERE target IS NULL',
    );
    db.exec(`CREATE INDEX IF NOT EXISTS package_manifests ON files(path,bytes)
      WHERE path='package.json' OR path GLOB '*/package.json'`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

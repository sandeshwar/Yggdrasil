import { posix as path } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Progress, Summary } from '../../shared/platform.js';
import { detectFrameworks, isFrameworkManifest } from '../../shared/frameworks.js';
import { analyze, createResolver, languageFor, LANGUAGE_VERSION } from '../languages/index.js';
import { discover, readText, warn, type ScanStats } from './files.js';

const configName = /^(?:tsconfig\.json|jsconfig\.json|package\.json|go\.mod|Cargo\.toml)$/;
const parent = (file: string) => (file.includes('/') ? path.dirname(file) : '');

function prepareWriters(db: DatabaseSync) {
  const removeFileIndex = db.prepare('DELETE FROM file_index WHERE rowid=?');
  const removeSymbolIndex = db.prepare(
    'DELETE FROM symbol_index WHERE rowid IN (SELECT id FROM symbols WHERE path=?)',
  );
  const removeSymbols = db.prepare('DELETE FROM symbols WHERE path=?');
  const removeImports = db.prepare('DELETE FROM dependencies WHERE src=?');
  const removeFile = db.prepare('DELETE FROM files WHERE id=?');
  const insertFile = db.prepare(
    'INSERT INTO files(path,parent,stamp,language,lines,bytes,complete) VALUES(?,?,?,?,?,?,?)',
  );
  const insertFileIndex = db.prepare('INSERT INTO file_index(rowid,path,body) VALUES(?,?,?)');
  const insertSymbol = db.prepare('INSERT INTO symbols(path,name,kind,line) VALUES(?,?,?,?)');
  const insertSymbolIndex = db.prepare('INSERT INTO symbol_index(rowid,name) VALUES(?,?)');
  const insertImport = db.prepare(
    'INSERT INTO dependencies(src,specifier,line,member,type_only) VALUES(?,?,?,?,?)',
  );
  return {
    remove(file: string, id: number) {
      removeFileIndex.run(id);
      removeSymbolIndex.run(file);
      removeSymbols.run(file);
      removeImports.run(file);
      removeFile.run(id);
    },
    add(file: string, stamp: string, bytes: number, text: string, stats: ScanStats) {
      const language = languageFor(file);
      const lines = 1 + (text.match(/\r\n|\n|\r/g)?.length ?? 0);
      let facts;
      try {
        facts = analyze(file, text);
      } catch {
        // Keep the file searchable even if a language plugin failed.
        warn(stats, 'Analysis failed for ' + file);
      }
      const row = insertFile.run(file, parent(file), stamp, language, lines, bytes, facts ? 1 : 0);
      insertFileIndex.run(row.lastInsertRowid, file, text);
      if (!facts) return;
      for (const { name, kind, line } of facts.symbols) {
        const symbol = insertSymbol.run(file, name, kind, line);
        insertSymbolIndex.run(symbol.lastInsertRowid, name);
      }
      for (const { specifier, line, member, typeOnly } of facts.imports)
        insertImport.run(file, specifier, line, member ?? null, typeOnly ? 1 : 0);
    },
  };
}

function folders(db: DatabaseSync, paths: readonly string[]) {
  const known = new Set<string>();
  db.exec('DELETE FROM folders');
  const addFolder = db.prepare('INSERT INTO folders(path,parent) VALUES(?,?)');
  for (const file of paths) {
    let dir = parent(file);
    while (dir && !known.has(dir)) {
      known.add(dir);
      addFolder.run(dir, parent(dir));
      dir = parent(dir);
    }
  }
}

export function scan(
  db: DatabaseSync,
  root: string,
  progress: (p: Progress) => void,
  cancelled: () => boolean,
): Summary {
  let last = 0;
  function check() {
    if (cancelled()) throw new Error('Indexing cancelled.');
  }
  function emit(phase: string, done: number, total: number, force = false) {
    check();
    const now = Date.now();
    if (force || now - last > 100) {
      last = now;
      progress({ phase, done, total });
    }
  }
  const stats: ScanStats = { skipped: 0, warnings: [] };
  db.exec('BEGIN IMMEDIATE');
  try {
    emit('Indexing files', 0, 0, true);
    // Plugin version changes invalidate every cached fact. A cancellation
    // must recover both old facts and the previous version marker.
    const metadata = db.prepare('SELECT version,summary FROM metadata').get();
    let frameworks: Summary['frameworks'];
    if (metadata?.version !== LANGUAGE_VERSION) {
      db.exec(`
        DELETE FROM file_index; DELETE FROM symbol_index;
        DELETE FROM files; DELETE FROM symbols; DELETE FROM folders; DELETE FROM dependencies;
      `);
      db.prepare('UPDATE metadata SET version=?').run(LANGUAGE_VERSION);
    } else if (typeof metadata.summary === 'string') {
      frameworks = (JSON.parse(metadata.summary) as Summary).frameworks;
    }
    const previous = new Map<string, { id: number; stamp: string }>();
    for (const row of db
      .prepare('SELECT path,id,CASE WHEN complete THEN stamp ELSE NULL END AS stamp FROM files')
      .iterate()) {
      check();
      previous.set(String(row.path), { id: Number(row.id), stamp: String(row.stamp) });
    }
    const writes = prepareWriters(db);
    let changed = 0;
    const relink: string[] = [];
    let reused = 0;
    let topologyChanged = false;
    let configChanged = false;
    for (const file of discover(root, stats, check)) {
      emit('Indexing files', changed + reused, 0);
      const old = previous.get(file.path);
      if (old?.stamp === file.stamp) {
        previous.delete(file.path);
        reused++;
        continue;
      }
      let source: string;
      try {
        source = readText(root, file.path, file.stamp);
      } catch {
        stats.skipped++;
        continue;
      }
      previous.delete(file.path);
      if (old) writes.remove(file.path, old.id);
      else topologyChanged = true;
      if (configName.test(path.basename(file.path))) configChanged = true;
      if (frameworks && !topologyChanged && isFrameworkManifest(file.path)) frameworks = undefined;
      writes.add(file.path, file.stamp, file.bytes, source, stats);
      changed++;
      if (!topologyChanged && !configChanged) relink.push(file.path);
    }
    for (const [file, { id }] of previous) {
      check();
      topologyChanged = true;
      writes.remove(file, id);
    }

    // A new or deleted file may satisfy imports from otherwise unchanged sources.
    // If paths and manifests are stable, resolve only freshly parsed files.
    const paths: string[] = [];
    if (topologyChanged || changed || !frameworks) {
      emit('Resolving dependencies', 0, 0, true);
      for (const { path } of db.prepare('SELECT path FROM files ORDER BY path').iterate()) {
        check();
        paths.push(String(path));
      }
    }
    const stampFor = db.prepare('SELECT stamp FROM files WHERE path=?');
    const retry = db.prepare('UPDATE files SET complete=0 WHERE path=?');
    function readManifest(file: string) {
      check();
      const stamp = stampFor.get(file)?.stamp;
      if (typeof stamp !== 'string') return;
      try {
        return readText(root, file, stamp);
      } catch {
        // Record a transient failure. The next refresh must reprocess this
        // manifest even if its timestamp stays the same.
        retry.run(file);
        warn(stats, 'Could not read manifest ' + file);
      }
    }
    if (topologyChanged) folders(db, paths);
    if (topologyChanged || !frameworks) {
      frameworks = detectFrameworks(paths, (file) =>
        isFrameworkManifest(file) ? readManifest(file) : undefined,
      );
    }
    if (topologyChanged || changed) {
      const resolve = createResolver(paths, (file) =>
        configName.test(path.basename(file)) ? readManifest(file) : undefined,
      );
      const update = db.prepare('UPDATE dependencies SET target=? WHERE rowid=?');
      const all = topologyChanged || configChanged;
      const select = db.prepare(
        'SELECT rowid,src,specifier,target,member FROM dependencies ' + (all ? 'NOT INDEXED' : 'WHERE src=?'),
      );
      const total = all ? Number(db.prepare('SELECT count(*) AS n FROM dependencies').get()?.n) : changed;
      let done = 0;
      function link(row: Record<string, unknown>) {
        const target =
          resolve(
            String(row.src),
            String(row.specifier),
            typeof row.member === 'string' ? row.member : undefined,
          ) ?? null;
        if (row.target !== target) update.run(target, Number(row.rowid));
      }
      if (all) {
        for (const row of select.iterate()) {
          link(row);
          emit('Resolving dependencies', ++done, total);
        }
      } else {
        for (const file of relink) {
          // Collect rows before changing the indexed target column.
          for (const row of select.all(file)) link(row);
          emit('Resolving dependencies', ++done, total);
        }
      }
    }

    const n = changed + reused;
    emit('Updating index', n, n, true);
    const summary: Summary = {
      files: n,
      frameworks,
      reused,
      ...stats,
      updated: Date.now(),
      symbols: Number(db.prepare('SELECT count(*) AS n FROM symbols').get()?.n),
      edges: Number(db.prepare('SELECT count(*) AS n FROM dependencies WHERE target IS NOT NULL').get()?.n),
      languages: db
        .prepare(
          `SELECT language AS name, count(*) AS count FROM files
        GROUP BY language ORDER BY count DESC, name`,
        )
        .all()
        .map((row) => ({
          name: String(row.name),
          count: Number(row.count),
        })),
    };
    check();
    db.prepare('UPDATE metadata SET summary=?').run(JSON.stringify(summary));
    db.exec('COMMIT');
    return summary;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

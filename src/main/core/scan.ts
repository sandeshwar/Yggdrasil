import { readFailure } from '../../shared/discovery.js';
import { CssOmissions } from '../../shared/cssParity/inputs.js';
import { posix as path } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ChangeSet, Progress, Summary } from '../../shared/platform.js';
import { detectFrameworks, isFrameworkManifest } from '../../shared/frameworks.js';
import {
  analyze,
  createResolver,
  isResolverConfig,
  languageFor,
  LANGUAGE_VERSION,
} from '../languages/index.js';
import { lstatSync } from 'node:fs';
import { checkedPath, signature, discover, readText, warn, type ScanStats } from './files.js';

const parent = (file: string) => (file.includes('/') ? path.dirname(file) : '');

const USAGE_BYTES = 256 * 1024;

function prepareWriters(db: DatabaseSync) {
  const removeFileIndex = db.prepare('DELETE FROM file_index WHERE rowid=?');
  const removeSymbolIndex = db.prepare(
    'DELETE FROM symbol_index WHERE rowid IN (SELECT id FROM symbols WHERE path=?)',
  );
  const removeSymbols = db.prepare('DELETE FROM symbols WHERE path=?');
  const removeImports = db.prepare('DELETE FROM dependencies WHERE src=?');
  const removeEmbeddings = db.prepare('DELETE FROM embeddings WHERE path=?');
  const removeFile = db.prepare('DELETE FROM files WHERE id=?');
  const insertFile = db.prepare(
    'INSERT INTO files(path,parent,stamp,language,lines,bytes,complete,usage) VALUES(?,?,?,?,?,?,?,?)',
  );
  const insertFileIndex = db.prepare('INSERT INTO file_index(rowid,path,body) VALUES(?,?,?)');
  const insertSymbol = db.prepare('INSERT INTO symbols(path,name,kind,line) VALUES(?,?,?,?)');
  const insertSymbolIndex = db.prepare('INSERT INTO symbol_index(rowid,name) VALUES(?,?)');
  const insertImport = db.prepare(
    'INSERT INTO dependencies(src,specifier,line,member,type_only,names) VALUES(?,?,?,?,?,?)',
  );
  return {
    remove(file: string, id: number) {
      removeFileIndex.run(id);
      removeSymbolIndex.run(file);
      removeSymbols.run(file);
      removeImports.run(file);
      removeEmbeddings.run(file);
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
      // Generated bundles can relate thousands of names. Fall back to the file.
      const usage = facts?.usage && JSON.stringify(facts.usage);
      const row = insertFile.run(
        file,
        parent(file),
        stamp,
        language,
        lines,
        bytes,
        facts ? 1 : 0,
        usage && usage.length <= USAGE_BYTES ? usage : null,
      );
      insertFileIndex.run(row.lastInsertRowid, file, text);
      if (!facts) return;
      for (const { name, kind, line } of facts.symbols) {
        const symbol = insertSymbol.run(file, name, kind, line);
        insertSymbolIndex.run(symbol.lastInsertRowid, name);
      }
      facts.imports.forEach(({ specifier, line, member, typeOnly }, i) => {
        const names = facts.bindings?.[i];
        insertImport.run(
          file,
          specifier,
          line,
          member ?? null,
          typeOnly ? 1 : 0,
          names ? JSON.stringify(names) : null,
        );
      });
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

// Some language plugins read their first manifest long after the resolver
// was built. Bind their reads to the transaction currently doing the work.
class ScanResolver {
  read?: (path: string) => string | undefined;
  readonly resolve: ReturnType<typeof createResolver>;
  constructor(paths: string[]) {
    this.resolve = createResolver(paths, (file) => (isResolverConfig(file) ? this.read?.(file) : undefined));
  }
}

export type IncrementalState = {
  changes?: ChangeSet;
  resolver?: ScanResolver;
  generation?: number;
  needsFullScan?: boolean;
  watch?: (directory: string) => void;
  begin?: () => void;
  end?: (complete: boolean) => void;
};

// Only edit files whose membership is already established. Anything that might
// affect ignore rules, membership or resolution requires full reconciliation.
function edits(db: DatabaseSync, root: string, paths: string[]) {
  if (!paths.length || paths.length > 256) return;
  const lookup = db.prepare('SELECT id,stamp FROM files WHERE path=? AND complete=1');
  const files = [];
  try {
    for (const file of new Set(paths)) {
      if (isResolverConfig(file) || path.basename(file) === '.gitignore' || isFrameworkManifest(file)) return;
      const old = lookup.get(file);
      if (!old) return;
      const stat = lstatSync(checkedPath(root, file));
      const stamp = signature(stat);
      if (stamp === old.stamp) continue;
      const text = readText(root, file, stamp);
      files.push({ path: file, stamp, bytes: stat.size, text, id: Number(old.id) });
      if (files.reduce((n, f) => n + f.bytes, 0) > 8 * 1024 * 1024) return;
    }
    return files;
  } catch {
    return;
  }
}

export function scan(
  db: DatabaseSync,
  root: string,
  progress: (p: Progress) => void,
  cancelled: () => boolean,
  state: IncrementalState = {},
  hints?: string[],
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
  let discovering = false;
  let acquired = false;
  try {
    // A busy writer can reject BEGIN after the monitor has consumed its
    // hints. The next scan must reconcile those edits too.
    db.exec('BEGIN IMMEDIATE');
    acquired = true;
    emit('Indexing files', 0, 0, true);
    // Plugin version changes invalidate every cached fact. A cancellation
    // must recover both old facts and the previous version marker.
    const metadata = db.prepare('SELECT version,summary,css_omissions FROM metadata').get();
    let prior: Summary | undefined;
    let frameworks: Summary['frameworks'];
    const changes: ChangeSet = { added: [], modified: [], removed: [], total: 0 };
    function record(kind: 'added' | 'modified' | 'removed', file: string) {
      if (prior && ++changes.total <= 256) changes[kind].push(file);
    }
    let previousGeneration = 0;
    if (metadata?.version !== LANGUAGE_VERSION) {
      // A rebuild discards extracted facts, but the generation must still
      // advance if the clock stalls or moves backwards across an upgrade.
      const previous = db
        .prepare(
          "SELECT CASE WHEN json_valid(summary) THEN json_extract(summary, '$.updated') END AS value FROM metadata",
        )
        .get()?.value;
      if (typeof previous === 'number' && Number.isSafeInteger(previous) && previous > 0)
        previousGeneration = previous;
      db.exec(`
        DELETE FROM file_index; DELETE FROM symbol_index; DELETE FROM embeddings;
        DELETE FROM files; DELETE FROM symbols; DELETE FROM folders; DELETE FROM dependencies;
      `);
      db.prepare('UPDATE metadata SET version=?').run(LANGUAGE_VERSION);
    } else if (typeof metadata.summary === 'string') {
      prior = JSON.parse(metadata.summary) as Summary;
      frameworks = prior.frameworks;
      previousGeneration = prior.updated;
    }
    // A second session may have refreshed the same on-disk cache. Never
    // reuse paths or import resolvers from a different committed generation.
    const same = prior && state.generation === prior.updated;
    const patch = same && !state.needsFullScan && hints && frameworks ? edits(db, root, hints) : undefined;
    if (patch && !patch.length && prior) {
      db.exec('COMMIT');
      state.changes = undefined;
      return prior;
    }
    if (!patch) {
      discovering = true;
      state.begin?.();
    }
    const previous = new Map<string, { id: number; stamp: string }>();
    if (!patch)
      for (const row of db
        .prepare('SELECT path,id,CASE WHEN complete THEN stamp ELSE NULL END AS stamp FROM files')
        .iterate()) {
        check();
        previous.set(String(row.path), { id: Number(row.id), stamp: String(row.stamp) });
      }
    const writes = prepareWriters(db);
    let changed = 0;
    const relink: string[] = [];
    let reused = patch && prior ? prior.files - patch.length : 0;
    if (patch && prior) {
      stats.warnings = prior.warnings?.slice() ?? [];
      stats.skipped = prior.skipped;
      for (const file of patch) {
        check();
        writes.remove(file.path, file.id);
        writes.add(file.path, file.stamp, file.bytes, file.text, stats);
        record('modified', file.path);
        relink.push(file.path);
        changed++;
      }
    }
    let topologyChanged = false;
    let configChanged = false;
    const omissions = new CssOmissions();
    if (!patch)
      for (const file of discover(root, stats, check, state.watch, (path) => omissions.add(path))) {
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
        } catch (error) {
          omissions.add(file.path);
          const warning = readFailure(file.path, error);
          if (warning) warn(stats, warning);
          stats.skipped++;
          continue;
        }
        previous.delete(file.path);
        record(old ? 'modified' : 'added', file.path);
        if (old) writes.remove(file.path, old.id);
        else topologyChanged = true;
        if (isResolverConfig(file.path)) configChanged = true;
        if (frameworks && !topologyChanged && isFrameworkManifest(file.path)) frameworks = undefined;
        writes.add(file.path, file.stamp, file.bytes, source, stats);
        changed++;
        if (!topologyChanged && !configChanged) relink.push(file.path);
      }
    for (const [file, { id }] of previous) {
      check();
      record('removed', file);
      topologyChanged = true;
      writes.remove(file, id);
    }
    // Remove outgoing edges of deleted sources before sampling. Incoming edges
    // from surviving callers still point at the old targets until relinking.
    if (prior && previous.size) {
      const affected = new Set<string>();
      const before = db.prepare('SELECT DISTINCT src FROM dependencies WHERE target=? ORDER BY src LIMIT 64');
      let remainingLookups = 256;
      for (const file of previous.keys()) {
        if (affected.size >= 64 || remainingLookups-- <= 0) break;
        check();
        for (const row of before.iterate(file)) {
          affected.add(String(row.src));
          if (affected.size >= 64) break;
        }
      }
      if (affected.size) changes.affected = [...affected];
    }

    // A new or deleted file may satisfy imports from otherwise unchanged sources.
    // If paths and manifests are stable, resolve only freshly parsed files.
    const paths: string[] = [];
    let resolver = same && !topologyChanged && !configChanged && frameworks ? state.resolver : undefined;
    if (!resolver && (topologyChanged || changed || !frameworks)) {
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
      resolver ??= new ScanResolver(paths);
      resolver.read = readManifest;
      const { resolve } = resolver;
      const update = db.prepare('UPDATE dependencies SET target=?,missing=? WHERE rowid=?');
      const all = topologyChanged || configChanged;
      const select = db.prepare(
        'SELECT rowid,src,specifier,target,member,missing FROM dependencies ' +
          (all ? 'NOT INDEXED' : 'WHERE src=?'),
      );
      const total = all ? Number(db.prepare('SELECT count(*) AS n FROM dependencies').get()?.n) : changed;
      let done = 0;
      function link(row: Record<string, unknown>) {
        const from = String(row.src);
        const specifier = String(row.specifier);
        const target =
          resolve(from, specifier, typeof row.member === 'string' ? row.member : undefined) ?? null;
        const missing = target === null && resolve.local?.(from, specifier) ? 1 : 0;
        if (row.target !== target || row.missing !== missing) update.run(target, missing, Number(row.rowid));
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
    const cssOmissions = patch ? metadata?.css_omissions : JSON.stringify(omissions.paths);
    // Consumers pin memory and casebook operations to this generation. A
    // sweep that only reuses files must not silently invalidate those pins.
    const unchanged =
      prior &&
      !changes.total &&
      cssOmissions === metadata?.css_omissions &&
      prior.skipped === stats.skipped &&
      JSON.stringify(prior.warnings ?? []) === JSON.stringify(stats.warnings);
    const summary: Summary = {
      files: n,
      frameworks,
      reused,
      ...stats,
      updated: prior && unchanged ? prior.updated : Math.max(Date.now(), previousGeneration + 1),
      symbols: Number(db.prepare('SELECT count(*) AS n FROM symbols').get()?.n),
      edges: Number(db.prepare('SELECT count(*) AS n FROM dependencies WHERE target IS NOT NULL').get()?.n),
      unresolved: Number(db.prepare('SELECT count(*) AS n FROM dependencies WHERE missing=1').get()?.n),
      languages:
        patch && prior
          ? prior.languages
          : db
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
    db.prepare('UPDATE metadata SET summary=?,css_omissions=?').run(
      JSON.stringify(summary),
      cssOmissions ?? null,
    );
    db.exec('COMMIT');
    // A delta against another writer's generation omits changes since our
    // caller's last view. Force navigation to revalidate the whole selection.
    state.changes = (state.generation === undefined || same) && changes.total ? changes : undefined;
    if (resolver) resolver.read = undefined;
    state.resolver = resolver;
    state.generation = summary.updated;
    state.needsFullScan = false;
    return summary;
  } catch (error) {
    // Rollback cannot restore discarded hints or the previous directory watches.
    state.needsFullScan = true;
    // A lazy plugin may have initialized from an uncommitted manifest.
    state.resolver = undefined;
    if (acquired && db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    if (discovering) state.end?.(!state.needsFullScan);
  }
}

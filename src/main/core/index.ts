import { ATLAS_SYMBOL_LIMIT, buildAtlas, type AtlasResult } from '../../shared/atlas.js';
import type { ReinventionSource } from '../../shared/sentinel.js';
import { describeCatalog } from './catalog.js';
import { compilerCache, clearCompilerCache } from './compiler.js';
import { reach } from './reach.js';
import type { ReachQuery } from '../../shared/reach.js';
import { StaticModel, DEFAULT_MODEL } from 'mini-semantic-search';
import { find, SemanticIndex, type MeaningSource, type SemanticResults } from '../../shared/meaning.js';
import { embeddingStore } from './embeddings.js';
import type { RecallQuery } from '../../shared/recall.js';
import type { ProfileKey } from '../protection.js';
import { recall, protectNotes } from './recall.js';
import { buildGraph } from '../../shared/graph.js';
import fs from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { Detail, Entry, Graph, Hit, Progress, SearchMode, Summary } from '../../shared/platform.js';
import { readText } from './files.js';
import { initialize } from './schema.js';
import { createResolver, isResolverConfig } from '../languages/index.js';
import { architecture } from './architecture.js';
import { rankFiles, type RankIndex } from '../../shared/rank.js';
import type { Importer, Usage } from '../../shared/symbolImpact.js';
import type { Unresolved } from '../../shared/unresolved.js';
import { scan, type IncrementalState } from './scan.js';
import { search } from './search.js';
import { type IncompleteSearch, literalPattern, symbolPathRank } from '../../shared/search.js';

function bounded(n: number, max: number) {
  return Number.isSafeInteger(n) ? Math.max(0, Math.min(n, max)) : 0;
}

let model: StaticModel | undefined;
/** One instance per workspace worker. No synchronous IO on the UI thread. */
export class WorkspaceIndex {
  private readonly root: string;
  private readonly db: DatabaseSync;
  private readonly incoming: StatementSync;
  private readonly outgoing: StatementSync;
  private readonly info: StatementSync;
  readonly cacheCompiler?: ReturnType<typeof compilerCache>;
  /** Vectors of whole files and, separately, of names alone. */
  private meanings: { text?: SemanticIndex; names?: SemanticIndex } = {};

  private readonly noteKey: ProfileKey;
  constructor(root: string, dbPath: string, key?: ProfileKey) {
    this.root = fs.realpathSync.native(root);
    if (!fs.statSync(this.root).isDirectory()) throw new Error('Select a workspace directory.');
    this.db = new DatabaseSync(dbPath);
    try {
      initialize(this.db, this.root);
      this.noteKey = protectNotes(this.db, this.root, key);
      if (dbPath !== ':memory:') this.cacheCompiler = compilerCache(this.db);
      this.db.function('symbol_path_rank', { deterministic: true }, (file) => symbolPathRank(String(file)));
      // Reuse one literal across metadata rows, before SQL ranking and LIMIT.
      let last: { query: string; pattern: RegExp } | undefined;
      this.db.function('literal_match', { deterministic: true }, (text, query) => {
        if (!last || last.query !== query)
          last = { query: String(query), pattern: literalPattern(String(query)) };
        return Number(last.pattern.test(String(text)));
      });
      this.info = this.db.prepare('SELECT path, language, lines, bytes, stamp FROM files WHERE path=?');
      this.incoming = this.db.prepare(
        'SELECT DISTINCT src AS path FROM dependencies WHERE target=? AND (?=0 OR type_only=0) ORDER BY src LIMIT ?',
      );
      this.outgoing = this.db.prepare(
        'SELECT DISTINCT target AS path FROM dependencies WHERE src=? AND target IS NOT NULL AND (?=0 OR type_only=0) ORDER BY target LIMIT ?',
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  readonly incremental: IncrementalState = {};
  latestChanges?: IncrementalState['changes'];
  private top?: string[];
  contains(path: string) {
    return !!this.info.get(path);
  }
  sourceBytes(path: string) {
    const row = this.info.get(path);
    return row && Number(row.bytes);
  }
  cssOmissions(): string[] | null {
    const value = this.db.prepare('SELECT css_omissions FROM metadata').get()?.css_omissions;
    return typeof value === 'string' ? JSON.parse(value) : null;
  }
  lineCount(path: string) {
    return Number(this.info.get(path)?.lines ?? 0);
  }
  popular() {
    return (this.top ??= this.hubs(20).concat(this.firstPaths(10)).slice(0, 20));
  }
  refresh(
    progress: (p: Progress) => void = () => {},
    cancelled: () => boolean = () => false,
    hints?: string[],
  ): Summary {
    const generation = this.incremental.generation;
    const summary = scan(this.db, this.root, progress, cancelled, this.incremental, hints);
    const changes = this.incremental.changes;
    if (this.cacheCompiler && changes && (changes.removed.length || changes.total > 256))
      clearCompilerCache(this.db);
    if (!hints || summary.updated !== generation) {
      this.meanings = {};
      this.latestChanges = this.incremental.changes;
      this.top = undefined;
    }
    return summary;
  }

  // For isolated CI checkout workers. Export metadata only and stream in index order.
  *catalogDefinitions() {
    const statement = this.db.prepare('SELECT path,name,line FROM symbols ORDER BY id');
    for (const row of statement.iterate()) {
      yield { path: String(row.path), name: String(row.name), line: Number(row.line) };
    }
  }
  catalog(id: string) {
    return describeCatalog(this.db, id, (path) => this.readSource(path));
  }
  summary(): Summary {
    const data = this.db.prepare('SELECT summary FROM metadata').get()?.summary;
    if (typeof data === 'string') return JSON.parse(data);
    return { files: 0, symbols: 0, edges: 0, skipped: 0, languages: [], updated: 0 };
  }

  list(dir: string, offset: number, limit: number): Entry[] {
    const start = bounded(offset, Number.MAX_SAFE_INTEGER);
    const count = bounded(limit, 500);
    const folders = this.db
      .prepare('SELECT path FROM folders WHERE parent=? ORDER BY path LIMIT ? OFFSET ?')
      .all(dir, count, start);
    const result: Entry[] = folders.map((row) => ({ path: String(row.path), language: '', directory: true }));
    if (folders.length === count) return result;
    const skipped =
      start && !folders.length
        ? start - Number(this.db.prepare('SELECT count(*) AS n FROM folders WHERE parent=?').get(dir)?.n)
        : 0;
    for (const row of this.db
      .prepare('SELECT path,language FROM files WHERE parent=? ORDER BY path LIMIT ? OFFSET ?')
      .iterate(dir, count - result.length, skipped)) {
      result.push({ path: String(row.path), directory: false, language: String(row.language) });
    }
    return result;
  }

  search(
    mode: SearchMode,
    query: string,
    limit: number,
    dir = '',
    onIncomplete?: IncompleteSearch,
    allowRead?: (bytes: number, path: string) => boolean,
  ): Hit[] {
    return search(this.db, this.root, mode, query, bounded(limit, 500), dir, onIncomplete, allowRead);
  }

  *sources(dir: string) {
    const rows = dir
      ? this.db
          .prepare('SELECT path,bytes FROM files WHERE path>=? AND path<? ORDER BY path')
          .iterate(dir + '/', dir + '0')
      : this.db.prepare('SELECT path,bytes FROM files ORDER BY path').iterate();
    for (const row of rows) {
      const path = String(row.path);
      yield { path, bytes: Number(row.bytes), read: () => this.readSource(path) };
    }
  }
  *resolvedImports() {
    const rows = this.db
      .prepare(
        'SELECT src,target,line,type_only,specifier FROM dependencies WHERE target IS NOT NULL ORDER BY src,target',
      )
      .iterate();
    for (const row of rows)
      yield {
        from: String(row.src),
        to: String(row.target),
        line: Number(row.line),
        typeOnly: !!row.type_only,
        relative: String(row.specifier).startsWith('.'),
      };
  }

  private vectors(text: boolean) {
    const kind = text ? 'text' : 'names';
    return (this.meanings[kind] ??= new SemanticIndex(
      (model ??= StaticModel.fromBytes(fs.readFileSync(DEFAULT_MODEL))),
      embeddingStore(this.db, text),
    ));
  }

  private readonly sentinelVectors = new Map<string, Float32Array>();

  sentinelSource(): ReinventionSource {
    const symStmt = this.db.prepare(
      'SELECT name, kind, line FROM symbols WHERE path=? ORDER BY line LIMIT 400',
    );
    let embedder: ((text: string) => Float32Array) | undefined;
    try {
      const m = (model ??= StaticModel.fromBytes(fs.readFileSync(DEFAULT_MODEL)));
      const cache = this.sentinelVectors;
      embedder = (text: string) => {
        const hit = cache.get(text);
        if (hit) {
          cache.delete(text);
          cache.set(text, hit);
          return hit;
        }
        const vec = m.embed(text);
        if (cache.size >= 4096) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(text, vec);
        return vec;
      };
    } catch {
      embedder = undefined;
    }
    return {
      paths: () => this.paths(''),
      definitions: (path) =>
        symStmt.all(path).map((row) => ({
          name: String(row.name),
          kind: String(row.kind),
          line: Number(row.line),
        })),
      readSource: (path) => this.readSource(path),
      embed: embedder,
    };
  }

  private *paths(dir: string) {
    // '/' sorts immediately before '0'. A binary range keeps a scoped
    // request on the path index even when directory names contain wildcards.
    const rows = dir
      ? this.db
          .prepare('SELECT path FROM files WHERE path>=? AND path<? ORDER BY path')
          .iterate(dir + '/', dir + '0')
      : this.db.prepare('SELECT path FROM files ORDER BY path').iterate();
    for (const { path } of rows) yield String(path);
  }

  /** Rank files for a question by words and meaning. text permits reading source. */
  find(
    query: string,
    limit: number,
    dir = '',
    text = true,
    budget = 1500,
    failed?: (path: string) => void,
  ): SemanticResults {
    const names = this.db.prepare('SELECT name,line FROM symbols WHERE path=? ORDER BY line LIMIT 5000');
    const source: MeaningSource = {
      rank: (...args) => this.rank(...args),
      paths: (dir) => this.paths(dir),
      fileCount: (dir) =>
        Number(
          (dir
            ? this.db
                .prepare('SELECT count(*) AS n FROM files WHERE path>=? AND path<?')
                .get(dir + '/', dir + '0')
            : this.db.prepare('SELECT count(*) AS n FROM files').get()
          )?.n,
        ),
      named: (name, dir) =>
        search(this.db, this.root, 'symbols', name, 12, dir).filter((hit) => hit.label === name),
      definitions: (path) =>
        names.all(path).map((row) => ({ name: String(row.name).slice(0, 128), line: Number(row.line) })),
      stamp: (path) => String(this.file(path).stamp),
      readSource: (path) => this.readSource(path),
    };
    return find(source, this.vectors(text), query, { dir, limit: bounded(limit, 500), text, budget, failed });
  }

  semantic(query: string, withMemory = false, dir = '') {
    const result = this.find(query, 32, dir);
    if (withMemory && query.trim())
      result.memories = this.vectors(true).related(
        query,
        recall(this.db, { type: 'recall', workspace: 'current', action: 'list' }, this.noteKey),
      );
    return result;
  }
  recall(q: RecallQuery) {
    if (q.action === 'list') return recall(this.db, q, this.noteKey);
    // Validate against the worker's generation under the writer lock. A
    // failed readback must not leave a saved or deleted note behind.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const generation = this.incremental.generation;
      if (generation !== undefined && this.summary().updated !== generation)
        throw new Error('The workspace index changed. Refresh and retry.');
      const entries = recall(this.db, q, this.noteKey);
      this.db.exec('COMMIT');
      return entries;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private file(path: string) {
    const file = this.info.get(path);
    if (!file) throw new Error('File is not in the active workspace index.');
    return file;
  }

  /** Validated full text for worker-local analyses such as change comparison. */
  readSource(path: string): string {
    const file = this.file(path);
    try {
      return readText(this.root, path, String(file.stamp));
    } catch {
      throw new Error('File has changed or is no longer readable. Refresh the workspace.');
    }
  }

  source(path: string, start: number, count: number): string[] {
    const source = this.readSource(path);
    const offset = Math.max(0, bounded(start, Number.MAX_SAFE_INTEGER) - 1);
    const limit = bounded(count, 1000);
    if (offset > source.length || !limit) return [];
    return source.split(/\r\n|[\r\n]/, offset + limit).slice(offset);
  }

  detail(path: string): Detail {
    const { language, lines, bytes } = this.file(path);
    const max = 500;
    const symbols = this.db
      .prepare('SELECT name,kind,line FROM symbols WHERE path=? ORDER BY line LIMIT ?')
      .all(path, max + 1);
    const imports = this.db
      .prepare(
        'SELECT specifier,line,target,type_only,member FROM dependencies WHERE src=? ORDER BY line,rowid LIMIT ?',
      )
      .all(path, max + 1);
    const dependents = this.db
      .prepare(
        'SELECT src,coalesce(min(line) FILTER (WHERE type_only=0), min(line)) AS line FROM dependencies WHERE target=? GROUP BY src ORDER BY src LIMIT ?',
      )
      .all(path, max + 1);
    return {
      path,
      language: String(language),
      lines: Number(lines),
      bytes: Number(bytes),
      symbols: symbols
        .slice(0, max)
        .map((row) => ({ name: String(row.name), kind: String(row.kind), line: Number(row.line) })),
      imports: imports.slice(0, max).map((row) => ({
        specifier: String(row.specifier),
        ...(row.member === 'require' && (language === 'TypeScript' || language === 'JavaScript')
          ? { loader: 'require' as const }
          : {}),
        ...(row.type_only ? { typeOnly: true } : {}),
        line: Number(row.line),
        ...(row.target === null ? {} : { target: String(row.target) }),
      })),
      dependents: dependents.slice(0, max).map((row) => ({ path: String(row.src), line: Number(row.line) })),
      truncated: [symbols, imports, dependents].some((rows) => rows.length > max),
    };
  }

  neighbors(path: string, direction: 'in' | 'out', limit: number, excludeTypes = false): string[] {
    return (direction === 'in' ? this.incoming : this.outgoing)
      .all(path, excludeTypes ? 1 : 0, bounded(limit, 10001))
      .map((row) => String(row.path));
  }

  /** Files that best cover the words of a question, without reading source. */
  rank(query: string, limit: number, dir = '', useText = true) {
    const db = this.db;
    const range = dir ? [dir + '/', dir + '0'] : [];
    const within = dir ? ' AND f.path>=? AND f.path<?' : '';
    const text = db.prepare(
      `SELECT f.path, bm25(file_index,0,1) AS score FROM file_index JOIN files AS f ON f.id=file_index.rowid
       WHERE file_index MATCH ?${within}`,
    );
    const names = db.prepare(
      `SELECT f.path, f.name, f.line FROM symbol_index JOIN symbols AS f ON f.id=symbol_index.rowid
       WHERE symbol_index MATCH ?${within} ORDER BY length(f.name) LIMIT 20000`,
    );
    const index: RankIndex = {
      fileCount: () =>
        Number(db.prepare('SELECT count(*) AS n FROM files AS f WHERE 1' + within).get(...range)?.n),
      stem: (stem) => {
        const phrase = '"' + stem.replaceAll('"', '""') + '"';
        const rows = !useText || [...stem].length < 3 ? [] : text.all('body:' + phrase, ...range);
        // SQLite returns smaller values for better matches.
        const best = rows.reduce((min, row) => Math.min(min, Number(row.score)), -1e-9);
        return {
          body: new Map(rows.map((row) => [String(row.path), Math.min(1, Number(row.score) / best)])),
          symbols:
            [...stem].length < 3
              ? []
              : names.all(phrase, ...range).map((row) => ({
                  path: String(row.path),
                  name: String(row.name),
                  line: Number(row.line),
                })),
        };
      },
    };
    return rankFiles(index, query, bounded(limit, 500));
  }

  usage(path: string): Usage | undefined {
    const value = this.db.prepare('SELECT usage FROM files WHERE path=?').get(path)?.usage;
    return typeof value === 'string' ? JSON.parse(value) : undefined;
  }
  importers(path: string, limit: number): Importer[] {
    return this.db
      .prepare('SELECT src,line,type_only,names FROM dependencies WHERE target=? ORDER BY src,line LIMIT ?')
      .all(path, bounded(limit, 10001))
      .map((row) => ({
        path: String(row.src),
        line: Number(row.line),
        typeOnly: !!row.type_only,
        ...(typeof row.names === 'string' ? { names: JSON.parse(row.names) } : {}),
      }));
  }
  unresolved(limit: number): Unresolved[] {
    return this.db
      .prepare('SELECT src,line,specifier FROM dependencies WHERE missing=1 ORDER BY src,line LIMIT ?')
      .all(bounded(limit, 5000))
      .map((row) => ({ path: String(row.src), line: Number(row.line), specifier: String(row.specifier) }));
  }

  /**
   * Imports that would lead to one of these unindexed paths if it existed.
   * target is the file they lead to instead, if any.
   */
  importsLeadingTo(paths: string[]) {
    const wanted = new Set(paths.filter((path) => !this.contains(path)));
    const result: (Unresolved & { to: string; target?: string })[] = [];
    if (!wanted.size) return result;
    const all = [...wanted];
    for (const { path } of this.db.prepare('SELECT path FROM files').iterate()) all.push(String(path));
    const resolve = createResolver(all.sort(), (file) => {
      if (!isResolverConfig(file) || wanted.has(file)) return;
      try {
        return this.readSource(file);
      } catch {
        return;
      }
    });
    const rows = this.db.prepare(
      'SELECT src,line,specifier,member,target FROM dependencies ORDER BY src,line',
    );
    for (const row of rows.iterate()) {
      const path = String(row.src);
      const specifier = String(row.specifier);
      const to = resolve(path, specifier, typeof row.member === 'string' ? row.member : undefined);
      if (to === undefined || !wanted.has(to)) continue;
      const target = row.target === null ? {} : { target: String(row.target) };
      result.push({ path, line: Number(row.line), specifier, to, ...target });
    }
    return result;
  }

  reach(q: ReachQuery) {
    return reach(this.db, q);
  }

  architecture(dir: string, limit: number): Graph {
    return architecture(this.db, dir, limit);
  }

  atlas(dir: string): AtlasResult {
    const files = dir
      ? this.db
          .prepare('SELECT path, language, lines, bytes FROM files WHERE path>=? AND path<? ORDER BY path')
          .all(dir + '/', dir + '0')
      : this.db.prepare('SELECT path, language, lines, bytes FROM files ORDER BY path').all();
    const edges = dir
      ? this.db
          .prepare(
            'SELECT src, target, type_only FROM dependencies WHERE target IS NOT NULL AND src>=? AND src<? AND target>=? AND target<?',
          )
          .iterate(dir + '/', dir + '0', dir + '/', dir + '0')
      : this.db.prepare('SELECT src, target, type_only FROM dependencies WHERE target IS NOT NULL').iterate();
    // Single indexed scan avoids N+1 SQLite queries across thousands of files.
    const symRows = dir
      ? this.db
          .prepare('SELECT path, name, kind, line FROM symbols WHERE path>=? AND path<? ORDER BY path, line')
          .iterate(dir + '/', dir + '0')
      : this.db.prepare('SELECT path, name, kind, line FROM symbols ORDER BY path, line').iterate();
    const symbols = new Map<
      string,
      { count: number; items: { name: string; kind: string; line: number }[] }
    >();
    for (const row of symRows) {
      const path = String(row.path);
      let entry = symbols.get(path);
      if (!entry) {
        entry = { count: 0, items: [] };
        symbols.set(path, entry);
      }
      entry.count++;
      if (entry.items.length < ATLAS_SYMBOL_LIMIT) {
        entry.items.push({ name: String(row.name), kind: String(row.kind), line: Number(row.line) });
      }
    }
    const empty = { count: 0, items: [] };
    return buildAtlas(
      dir,
      files.map((row) => ({
        path: String(row.path),
        language: String(row.language),
        lines: Number(row.lines),
        bytes: Number(row.bytes),
      })),
      (function* () {
        for (const row of edges) {
          yield {
            from: String(row.src),
            to: String(row.target),
            typeOnly: !!row.type_only,
          };
        }
      })(),
      (path) => symbols.get(path) ?? empty,
    );
  }

  graph(path: string | null, depth: number, limit: number): Graph {
    return buildGraph(this, path, depth, limit);
  }

  language(path: string): string {
    return String(this.file(path).language);
  }

  edgesAmong(paths: string[], limit: number): Graph['edges'] {
    const selected = JSON.stringify(paths);
    return this.db
      .prepare(
        `
      SELECT DISTINCT src, target FROM dependencies
      WHERE src IN (SELECT value FROM json_each(?))
        AND target IN (SELECT value FROM json_each(?))
      ORDER BY src,target LIMIT ?
    `,
      )
      .all(selected, selected, bounded(limit, 2001))
      .map((row) => ({
        from: String(row.src),
        to: String(row.target),
      }));
  }

  firstPaths(limit: number): string[] {
    return this.db
      .prepare('SELECT path FROM files ORDER BY path LIMIT ?')
      .all(bounded(limit, 500))
      .map((row) => String(row.path));
  }

  hubs(limit: number): string[] {
    return this.db
      .prepare(
        `
      SELECT file FROM (
        SELECT src AS file FROM dependencies WHERE target IS NOT NULL
        UNION ALL
        SELECT target AS file FROM dependencies WHERE target IS NOT NULL
      ) GROUP BY file ORDER BY count(*) DESC, file LIMIT ?
    `,
      )
      .all(bounded(limit, 500))
      .map((row) => String(row.file));
  }
}

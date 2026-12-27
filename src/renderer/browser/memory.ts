import { simulate } from '../../shared/simulation.js';
import { systems } from '../../shared/systems.js';
import { SemanticIndex, semanticSearch } from '../../shared/meaning.js';
import { StaticModel } from 'mini-semantic-search';
import { dataflow } from '../../shared/dataflow.js';
import { investigate } from '../../shared/investigate.js';
import { inspect } from '../../shared/inspection.js';
import { knowledge } from '../../shared/knowledge.js';
import { checkBoundaries } from '../../shared/boundaries.js';
import { symbolPathRank } from '../../shared/search.js';
import { detectFrameworks } from '../../shared/frameworks.js';
import { analyze, createResolver, languageFor } from '../../main/languages/index.js';
import {
  GRAPH_LIMIT,
  PAGE_SIZE,
  RESULT_LIMIT,
  type Detail,
  type Entry,
  type Hit,
  type Progress,
  type Query,
  type Results,
  type SearchMode,
  type Summary,
} from '../../shared/platform.js';
import { buildGraph, type GraphSource } from '../../shared/graph.js';
import { buildArchitecture } from '../../shared/architecture.js';
import { validate } from '../../main/validation.js';
import { impact, tracedPath } from '../../shared/traversal.js';
import { sources, type Selection } from './files.js';

type ParsedDetail = Omit<Detail, 'imports'> & {
  imports: (Detail['imports'][number] & { member?: string })[];
};
type RecordData = { body: string; detail: ParsedDetail; outgoing: string[]; typeOnly?: Set<string> };
type Report = (progress: Progress) => void;
const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export class MemoryIndex implements GraphSource {
  private readonly data = new Map<string, RecordData>();
  private readonly children = new Map<string, Entry[]>([['', []]]);
  private readonly ranked: string[] = [];
  private readonly info: Summary = {
    files: 0,
    symbols: 0,
    edges: 0,
    skipped: 0,
    languages: [],
    updated: 0,
    warnings: [],
  };

  static async build(selection: Selection, report: Report = () => {}) {
    const index = new MemoryIndex();
    const langs = new Map<string, number>();
    const info = index.info;
    const total = selection.files.size;
    let facts = 0;
    report({ phase: 'Indexing files', done: 0, total });
    for await (const { path, body, bytes } of sources(selection)) {
      const language = languageFor(path);
      const detail: Detail = {
        path,
        bytes,
        language,
        lines: (body.match(/\r\n|[\r\n]/g)?.length ?? 0) + 1,
        symbols: [],
        imports: [],
        dependents: [],
      };
      try {
        const parsed = analyze(path, body);
        detail.symbols = parsed.symbols;
        detail.imports = parsed.imports;
      } catch {
        if (info.warnings!.length < 10) info.warnings!.push('Analysis failed for ' + path);
      }
      facts += detail.imports.length + detail.symbols.length;
      if (facts > 250_000)
        throw new Error('Too many definitions and imports for the browser. Use the desktop app.');
      info.symbols += detail.symbols.length;
      index.data.set(path, { body, detail, outgoing: [] });
      index.addEntry({ path, directory: false, language });
      langs.set(language, (langs.get(language) ?? 0) + 1);
      report({ phase: 'Indexing files', done: ++info.files, total });
    }
    info.skipped = selection.skipped + total - info.files;
    info.languages = Array.from(langs, ([name, count]) => ({ name, count })).sort(
      (a, b) => b.count - a.count || compare(a.name, b.name),
    );
    for (const children of index.children.values()) {
      children.sort((a, b) => Number(b.directory) - Number(a.directory) || compare(a.path, b.path));
    }
    index.link(report);
    info.updated = Date.now();
    return index;
  }

  private addEntry(entry: Entry) {
    const dir = parent(entry.path);
    if (!this.children.has(dir)) {
      this.children.set(dir, []);
      this.addEntry({ path: dir, directory: true, language: '' });
    }
    this.children.get(dir)!.push(entry);
  }

  private link(report: Report) {
    const paths = [...this.data.keys()];
    this.info.frameworks = detectFrameworks(paths, (file) => this.data.get(file)?.body);
    const resolve = createResolver(paths, (file) => this.data.get(file)?.body);
    const ranks = new Map<string, number>();
    const increment = (path: string) => ranks.set(path, (ranks.get(path) ?? 0) + 1);
    let done = 0;
    for (const [path, file] of this.data) {
      const targets = new Map<string, ParsedDetail['imports'][number]>();
      for (const dep of file.detail.imports) {
        const target = resolve(path, dep.specifier, dep.member);
        delete dep.member;
        if (!target) continue;
        dep.target = target;
        this.info.edges++;
        increment(path);
        increment(target);
        const first = targets.get(target);
        if (!first || (first.typeOnly && !dep.typeOnly)) targets.set(target, dep);
      }
      file.outgoing = [...targets.keys()].sort();
      for (const [target, dep] of targets) {
        this.file(target).detail.dependents.push({ path, line: dep.line });
        if (dep.typeOnly) (file.typeOnly ??= new Set()).add(target);
      }
      report({ phase: 'Resolving dependencies', done: ++done, total: paths.length });
    }
    this.ranked.push(...[...ranks.keys()].sort((a, b) => ranks.get(b)! - ranks.get(a)! || compare(a, b)));
  }

  private file(path: string) {
    const file = this.data.get(path);
    if (!file) throw new Error('File is not in the active workspace index.');
    return file;
  }

  language(path: string) {
    return this.file(path).detail.language;
  }
  summary() {
    return this.info;
  }
  hubs(limit: number) {
    return this.ranked.slice(0, limit);
  }
  firstPaths(limit: number) {
    return [...this.data.keys()].slice(0, limit);
  }
  neighbors(path: string, direction: 'in' | 'out', limit: number, excludeTypes = false) {
    const file = this.file(path);
    if (excludeTypes) {
      const result: string[] = [];
      if (direction === 'in') {
        for (const ref of file.detail.dependents) {
          if (result.length >= limit) break;
          if (!this.file(ref.path).typeOnly?.has(path)) result.push(ref.path);
        }
      } else {
        for (const target of file.outgoing) {
          if (result.length >= limit) break;
          if (!file.typeOnly?.has(target)) result.push(target);
        }
      }
      return result;
    }
    return direction === 'in'
      ? file.detail.dependents.slice(0, limit).map((ref) => ref.path)
      : file.outgoing.slice(0, limit);
  }

  private meanings?: SemanticIndex;
  private model?: StaticModel;
  private meaningDir = '';
  private loading?: Promise<void>;
  async loadMeanings() {
    this.loading ??= StaticModel.load()
      .then((model) => {
        this.model = model;
      })
      .catch((error) => {
        this.loading = undefined;
        throw error;
      });
    await this.loading;
  }
  private *files(dir = '') {
    for (const { detail } of this.data.values()) if (!dir || detail.path.startsWith(dir + '/')) yield detail;
  }

  private *sources(dir: string) {
    for (const { path } of this.files(dir)) yield { path, read: () => this.file(path).body };
  }
  private *edges() {
    for (const { path, imports } of this.files()) {
      for (const dep of imports) {
        if (dep.target)
          yield {
            from: path,
            to: dep.target,
            line: dep.line,
            typeOnly: !!dep.typeOnly,
            relative: dep.specifier.startsWith('.'),
          };
      }
    }
  }

  private search(mode: SearchMode, query: string, dir = '') {
    if (query.length > 256 || /[\r\n\0]/.test(query))
      throw new Error('Search one line up to 256 characters.');
    const hits: Hit[] = [];
    if (mode === 'text' && [...query].length < 3) return hits;
    const needle = query.toLowerCase();
    for (const [path, { detail, body }] of this.data) {
      if (dir && !path.startsWith(dir + '/')) continue;
      if (mode === 'files' && path.toLowerCase().includes(needle)) {
        hits.push({ path, line: 1, label: path, kind: detail.language });
      } else if (mode === 'symbols') {
        for (const { name, kind, line } of detail.symbols) {
          if (name.toLowerCase().includes(needle)) hits.push({ path, label: name, line, kind });
        }
      } else if (mode === 'text' && body.toLowerCase().includes(needle)) {
        let line = 0;
        for (const text of body.split(/\r\n|[\r\n]/)) {
          line++;
          const offset = text.toLowerCase().indexOf(needle);
          if (offset < 0) continue;
          const label = text.slice(Math.max(offset - 80, 0), offset + query.length + 100).trim();
          hits.push({ path, line, label, kind: 'text' });
          if (hits.length >= RESULT_LIMIT) return hits;
        }
      }
      if (!needle && hits.length >= RESULT_LIMIT) break;
    }
    if (needle && mode !== 'text') {
      hits.sort(
        (a, b) =>
          Number(b.label === query) - Number(a.label === query) ||
          a.label.length - b.label.length ||
          compare(a.label, b.label) ||
          (a.label === query ? symbolPathRank(a.path) - symbolPathRank(b.path) : 0) ||
          compare(a.path, b.path) ||
          a.line - b.line,
      );
    }
    return hits.slice(0, RESULT_LIMIT);
  }

  execute(q: Query): Results[keyof Results] {
    validate(q);
    switch (q.type) {
      case 'list':
        return this.children.get(q.dir)?.slice(q.offset, q.offset + PAGE_SIZE) ?? [];
      case 'recall':
        throw new Error('Repository memory requires the desktop app.');
      case 'systems':
        return systems(this.sources(q.dir), q);
      case 'simulation':
        return simulate(this.files(), this.edges(), q);
      case 'boundaries':
        return checkBoundaries(this.files(), this.edges(), q.policy, this.summary().warnings?.length);
      case 'semantic':
        if (!this.model) throw new Error('Load the local search model first.');
        if (this.meaningDir !== (q.dir ?? '')) {
          this.meanings = undefined;
          this.meaningDir = q.dir ?? '';
        }
        this.meanings ??= new SemanticIndex(this.model, this.files(q.dir));
        return semanticSearch(this.meanings, q.query, (word) => this.search('symbols', word, q.dir));
      case 'investigate':
        return investigate(
          {
            search: (mode, term, limit) => this.search(mode, term).slice(0, limit),
            detail: (path) => this.execute({ type: 'detail', path }) as Detail,
            readSource: (path) => this.file(path).body,
          },
          q.query,
        );
      case 'inspect':
        return inspect(
          {
            detail: (path) => this.execute({ type: 'detail', path }) as Detail,
            readSource: (path) => this.file(path).body,
            neighbors: this.neighbors.bind(this),
          },
          q.path,
        );
      case 'dataflow':
        return dataflow(
          {
            detail: (path) => this.execute({ type: 'detail', path }) as Detail,
            readSource: (path) => this.file(path).body,
          },
          q,
        );
      case 'knowledge':
        return knowledge(
          {
            detail: (path) => this.execute({ type: 'detail', path }) as Detail,
            readSource: (path) => this.file(path).body,
          },
          q,
        );
      case 'reach':
      case 'traceSource':
      case 'fileVersion':
        throw new Error('This operation requires a desktop workspace.');
      case 'overview':
      case 'evolution':
      case 'timeline':
      case 'catalog':
      case 'reviewProof':
      case 'working':
      case 'review':
        throw new Error('Git comparisons require the desktop app.');
      case 'architecture':
        return buildArchitecture(q.dir, GRAPH_LIMIT, this.files(), this.edges());
      case 'graph':
        return buildGraph(this, q.path, q.depth, GRAPH_LIMIT);
      case 'detail': {
        const { symbols, imports, dependents, ...meta } = this.file(q.path).detail;
        return {
          ...meta,
          symbols: symbols.slice(0, 500),
          imports: imports.slice(0, 500),
          dependents: dependents.slice(0, 500),
          truncated: [symbols, imports, dependents].some((list) => list.length > 500),
        };
      }
      case 'source': {
        const offset = q.start - 1;
        return this.file(q.path)
          .body.split(/\r\n|[\r\n]/, offset + Math.min(q.count, 500))
          .slice(offset);
      }
      case 'impact':
        this.file(q.path);
        return impact(this, q.path, undefined, q.excludeTypes);
      case 'trace':
        this.file(q.path);
        this.file(q.target);
        return tracedPath(this, q.path, q.target, q.excludeTypes);
      case 'compare':
      case 'history':
        throw new Error('Git history is available in the desktop app. Browser folders exclude .git.');
      case 'search':
        return this.search(q.mode, q.query);
    }
  }
}

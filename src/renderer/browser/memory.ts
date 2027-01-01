import { ATLAS_SYMBOL_LIMIT, buildAtlas } from '../../shared/atlas.js';
import { detectReinventions, SENTINEL_MAX_PATHS } from '../../shared/sentinel.js';
import { runAnalysis, type AnalysisIndex } from '../../shared/analysisQuery.js';
import { simulate } from '../../shared/simulation.js';
import { cssParity } from '../../shared/cssParity/audit.js';
import { CssOmissions } from '../../shared/cssParity/inputs.js';
import { systems } from '../../shared/systems.js';
import { find, SemanticIndex, type SemanticResults } from '../../shared/meaning.js';
import { StaticModel } from 'mini-semantic-search';
import { checkBoundaries } from '../../shared/boundaries.js';
import { rankFiles, type RankIndex } from '../../shared/rank.js';
import { literalPattern, symbolPathRank } from '../../shared/search.js';
import { detectFrameworks } from '../../shared/frameworks.js';
import { analyze, createResolver, languageFor, type Analysis } from '../../main/languages/index.js';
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
import { usesOf, type Binding, type Importer, type Usage } from '../../shared/symbolImpact.js';
import type { Unresolved } from '../../shared/unresolved.js';
import { fileImpact, tracedPath } from '../../shared/traversal.js';
import { sources, type Selection } from './files.js';

type ParsedDetail = Omit<Detail, 'imports'> & {
  imports: (Detail['imports'][number] & { member?: string })[];
};
type RecordData = {
  body: string;
  detail: ParsedDetail;
  outgoing: string[];
  typeOnly?: Set<string>;
  usage?: Usage;
  bindings?: (Binding[] | undefined)[];
  importers: Importer[];
};
type Report = (progress: Progress) => void;
const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export class MemoryIndex implements GraphSource, AnalysisIndex {
  private readonly data = new Map<string, RecordData>();
  private readonly omissions = new CssOmissions();
  private readonly children = new Map<string, Entry[]>([['', []]]);
  private readonly ranked: string[] = [];
  private readonly missing: Unresolved[] = [];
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
    const warn = (message: string) => {
      if (info.warnings!.length < 10) info.warnings!.push(message.slice(0, 300));
    };
    for await (const { path, body, bytes } of sources(selection, warn, index.omissions)) {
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
      let parsed: Analysis | undefined;
      try {
        parsed = analyze(path, body);
        detail.symbols = parsed.symbols;
        detail.imports = parsed.imports;
      } catch {
        warn('Analysis failed for ' + path);
      }
      facts += detail.imports.length + detail.symbols.length;
      if (facts > 250_000)
        throw new Error('Too many definitions and imports for the browser. Use the desktop app.');
      info.symbols += detail.symbols.length;
      index.data.set(path, {
        body,
        detail,
        outgoing: [],
        importers: [],
        usage: parsed?.usage,
        bindings: parsed?.bindings,
      });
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
      for (const [i, dep] of file.detail.imports.entries()) {
        const target = resolve(path, dep.specifier, dep.member);
        if (dep.member === 'require' && ['TypeScript', 'JavaScript'].includes(file.detail.language))
          dep.loader = 'require';
        delete dep.member;
        if (!target) {
          if (resolve.local?.(path, dep.specifier))
            this.missing.push({ path, line: dep.line, specifier: dep.specifier });
          continue;
        }
        dep.target = target;
        const names = file.bindings?.[i];
        this.file(target).importers.push({
          path,
          line: dep.line,
          typeOnly: !!dep.typeOnly,
          ...(names ? { names } : {}),
        });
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
    this.info.unresolved = this.missing.length;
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

  private cssEngine?: WebAssembly.Module;
  async loadCssParity() {
    this.cssEngine ??= (await import('./cssParity.js')).engine;
  }

  private model?: StaticModel;
  private meanings?: SemanticIndex;
  private loading?: Promise<void>;
  async loadMeanings() {
    this.loading ??= StaticModel.load()
      .then((model) => {
        this.model = model;
        this.meanings = new SemanticIndex(model);
      })
      .catch((error) => {
        this.loading = undefined;
        throw error;
      });
    await this.loading;
  }
  /** Rank files for a question by words and, once the model is loaded, meaning. */
  find(
    query: string,
    limit: number,
    dir = '',
    text = true,
    budget = 1500,
    failed?: (path: string) => void,
  ): SemanticResults {
    const files = () => this.files(dir);
    return find(
      {
        rank: (...args) => this.rank(...args),
        *paths() {
          for (const { path } of files()) yield path;
        },
        fileCount: () => [...files()].length,
        named: (name, dir) => this.search('symbols', name, 12, dir).filter((hit) => hit.label === name),
        definitions: (path) =>
          this.file(path)
            .detail.symbols.slice(0, 5000)
            .map(({ name, line }) => ({ name: name.slice(0, 128), line })),
        readSource: (path) => this.readSource(path),
      },
      this.meanings,
      query,
      { dir, limit, text, budget, failed },
    );
  }
  /** The same ranking as the desktop index, counting words in the loaded text. */
  rank(query: string, limit: number, dir = '', useText = true) {
    const files = [...this.files(dir)];
    const average = files.reduce((n, file) => n + file.bytes, 0) / Math.max(1, files.length);
    const index: RankIndex = {
      fileCount: () => files.length,
      stem: (stem) => {
        const pattern = new RegExp(stem, 'giu');
        const body = new Map<string, number>();
        const symbols: ReturnType<RankIndex['stem']>['symbols'] = [];
        let best = 1e-9;
        for (const { path, bytes, symbols: names } of files) {
          const count = useText ? this.file(path).body.match(pattern)?.length : 0;
          if (count) {
            const score = (count * 2.2) / (count + 1.2 * (0.25 + (0.75 * bytes) / Math.max(1, average)));
            body.set(path, score);
            best = Math.max(best, score);
          }
          for (const { name, line } of names)
            if (name.search(pattern) >= 0) symbols.push({ path, name, line });
        }
        for (const [path, score] of body) body.set(path, score / best);
        return { body, symbols };
      },
    };
    return rankFiles(index, query, limit);
  }
  private *files(dir = '') {
    for (const { detail } of this.data.values()) if (!dir || detail.path.startsWith(dir + '/')) yield detail;
  }

  *sources(dir: string) {
    for (const { path, bytes } of this.files(dir)) yield { path, bytes, read: () => this.file(path).body };
  }
  usage(path: string) {
    return this.data.get(path)?.usage;
  }
  importers(path: string, limit: number) {
    return this.data.get(path)?.importers.slice(0, limit) ?? [];
  }
  unresolved(limit: number) {
    return this.missing.slice(0, limit);
  }
  sourceBytes(path: string) {
    return this.data.get(path)?.detail.bytes;
  }
  cssOmissions() {
    return this.omissions.paths;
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

  edgesAmong(paths: string[], limit: number) {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    const visible = new Set(paths);
    const links: { from: string; to: string }[] = [];
    for (const from of [...visible].sort()) {
      for (const to of this.file(from).outgoing) {
        if (!visible.has(to)) continue;
        links.push({ from, to });
        if (links.length >= limit) return links;
      }
    }
    return links;
  }

  readSource(path: string) {
    return this.file(path).body;
  }

  detail(path: string): Detail {
    const { symbols, imports, dependents, ...meta } = this.file(path).detail;
    return {
      ...meta,
      symbols: symbols.slice(0, 500),
      imports: imports.slice(0, 500),
      dependents: dependents.slice(0, 500),
      truncated: [symbols, imports, dependents].some((list) => list.length > 500),
    };
  }

  search(mode: SearchMode, query: string, limit = RESULT_LIMIT, dir = '') {
    if (query.length > 256 || /[\r\n\0]/.test(query))
      throw new Error('Search one line up to 256 characters.');
    const hits: Hit[] = [];
    if (!limit || (mode === 'text' && [...query].length < 3)) return hits;
    const literal = literalPattern(query);
    for (const [path, { detail, body }] of this.data) {
      if (dir && !path.startsWith(dir + '/')) continue;
      if (mode === 'files') {
        if (literal.test(path)) hits.push({ path, line: 1, label: path, kind: detail.language });
      } else if (mode === 'symbols') {
        for (const { name, kind, line } of detail.symbols) {
          if (literal.test(name)) hits.push({ path, label: name, line, kind });
        }
      } else if (literal.test(body)) {
        let line = 0;
        for (const text of body.split(/\r\n|[\r\n]/)) {
          line++;
          const offset = text.search(literal);
          if (offset < 0) continue;
          const label = text.slice(Math.max(offset - 80, 0), offset + query.length + 100).trim();
          hits.push({ path, line, label, kind: 'text' });
          if (hits.length >= limit) return hits;
        }
      }
      if (!query && hits.length >= limit) break;
    }
    if (query && mode !== 'text') {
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
    return hits.slice(0, limit);
  }

  execute(q: Query): Results[keyof Results] {
    validate(q);
    switch (q.type) {
      case 'list':
        return this.children.get(q.dir)?.slice(q.offset, q.offset + PAGE_SIZE) ?? [];
      case 'recall':
        throw new Error('Repository memory requires the desktop app.');
      case 'cssParity':
        if (!this.cssEngine) throw new Error('Load the CSS analyzer first.');
        return cssParity(this, q.dir, this.cssEngine, q);
      case 'systems':
        return systems(this.sources(q.dir), q);
      case 'simulation':
        return simulate(this.files(), this.edges(), q);
      case 'boundaries':
        return checkBoundaries(this.files(), this.edges(), q.policy, this.summary().warnings?.length);
      case 'semantic':
        if (!this.meanings) throw new Error('Load the local search model first.');
        return this.find(q.query, 32, q.dir);
      case 'reach':
      case 'traceSource':
      case 'fileVersion':
        throw new Error('This operation requires a desktop workspace.');
      case 'overview':
      case 'evolution':
      case 'timeline':
      case 'catalog':
      case 'reviewProof':
      case 'affected':
      case 'working':
      case 'review':
        throw new Error('Git comparisons require the desktop app.');
      case 'atlas':
        return buildAtlas(q.dir ?? '', this.files(q.dir ?? ''), this.edges(), (path) => {
          const symbols = this.data.get(path)?.detail.symbols ?? [];
          return {
            count: symbols.length,
            items: symbols.slice(0, ATLAS_SYMBOL_LIMIT),
          };
        });
      case 'sentinel': {
        const targets = [...new Set(q.paths ?? [])]
          .filter((p) => this.data.has(p))
          .slice(0, SENTINEL_MAX_PATHS);
        if (!targets.length) {
          return {
            targets: [],
            reinventions: [],
            twins: [],
            decisions: [],
            contracts: [],
            partial: false,
            reasons: ['browser_mode'],
          };
        }
        const anti = detectReinventions(
          {
            paths: () => this.data.keys(),
            definitions: (path) => this.data.get(path)?.detail.symbols ?? [],
            readSource: (path) => this.data.get(path)?.body ?? '',
            embed: this.model ? (text) => this.model!.embed(text) : undefined,
          },
          targets,
          900,
        );
        return {
          targets,
          reinventions: anti.hits,
          twins: [],
          decisions: [],
          contracts: [],
          partial: anti.partial,
          reasons: anti.partial ? ['browser_mode', 'reinvention_limit'] : ['browser_mode'],
        };
      }
      case 'architecture':
        return buildArchitecture(q.dir, GRAPH_LIMIT, this.files(), this.edges());
      case 'graph':
        return buildGraph(this, q.path, q.depth, GRAPH_LIMIT);
      case 'detail':
        return this.detail(q.path);
      case 'source': {
        const offset = q.start - 1;
        return this.file(q.path)
          .body.split(/\r\n|[\r\n]/, offset + Math.min(q.count, 500))
          .slice(offset);
      }
      case 'impact':
        this.file(q.path);
        return fileImpact(this, q.path, q.excludeTypes);
      case 'symbolImpact':
        return usesOf(this, q.path, q.symbol, q.excludeTypes);
      case 'trace':
        this.file(q.path);
        this.file(q.target);
        return tracedPath(this, q.path, q.target, q.excludeTypes);
      case 'compare':
      case 'history':
        throw new Error('Git history is available in the desktop app. Browser folders exclude .git.');
      case 'textSearch':
        return { hits: this.search('text', q.query, RESULT_LIMIT, q.dir), incomplete: false };
      case 'search':
        return this.search(q.mode, q.query, RESULT_LIMIT, q.dir);
      default:
        return runAnalysis(this, q);
    }
  }
}

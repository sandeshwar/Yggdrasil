import semver from 'semver';
import { validPackage } from './reach.js';
import { looksLikeTest } from './reports/index.js';
import { validReviewPath } from './review.js';

export type CatalogPackage = {
  name: string;
  path: string;
  version: string;
  requires: { name: string; range: string }[];
};
export type CatalogSymbol = { name: string; path: string; line: number };
export type CatalogShard = {
  format: 1;
  id: string;
  created: number;
  files: number;
  symbols: number;
  partial: boolean;
  packages: CatalogPackage[];
  definitions: CatalogSymbol[];
};
export type CatalogSource = { open(id: string): Promise<CatalogShard[] | null> };
type SymbolMatch = CatalogSymbol & { repo: string };

// Search across all shards before paging. Keep at most one page per rank
// so a path matching every file cannot crowd out a later exact definition.
export function findCatalogSymbols(shards: CatalogShard[], term: string, limit: number): SymbolMatch[] {
  const query = term.trim().toLowerCase();
  const exact: SymbolMatch[] = [],
    tests: SymbolMatch[] = [],
    prefixes: SymbolMatch[] = [],
    names: SymbolMatch[] = [],
    paths: SymbolMatch[] = [];
  for (const repo of shards) {
    for (const d of repo.definitions) {
      const name = d.name.toLowerCase();
      let bucket: SymbolMatch[];
      if (!query) bucket = exact;
      else if (name === query) bucket = looksLikeTest(d.path) ? tests : exact;
      else if (name.startsWith(query)) bucket = prefixes;
      else if (name.includes(query)) bucket = names;
      else if (paths.length < limit && d.path.toLowerCase().includes(query)) bucket = paths;
      else continue;
      if (bucket.length < limit) bucket.push({ ...d, repo: repo.id });
      if (exact.length >= limit) return exact;
    }
  }
  return exact.concat(tests, prefixes, names, paths).slice(0, limit);
}

export type Module = CatalogPackage & { repo: string };
export type Dependency = {
  consumer: Module;
  requested: string;
  status: 'compatible' | 'mismatch' | 'unknown' | 'ambiguous';
};
export function catalogId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w][\w.-]{0,79}$/.test(value);
}
const text = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 160 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v);
export const validDefinition = (d: CatalogSymbol) =>
  !!d &&
  text(d.name) &&
  d.name.length > 0 &&
  validReviewPath(d.path) &&
  d.path.length <= 512 &&
  Number.isSafeInteger(d.line) &&
  d.line >= 1 &&
  d.line <= 2000000;

// Drop custom registries, Git URLs and arbitrary package metadata, which may carry credentials.
export function publicRange(input: unknown) {
  if (!text(input)) return '';
  const raw = input.replace(/^workspace:/, '').trim();
  if (input.startsWith('workspace:') && ['*', '^', '~'].includes(raw)) return 'workspace:' + raw;
  return raw && /^[\dA-Za-z<>=~^.*| -]+$/.test(raw) && semver.validRange(raw)
    ? input.startsWith('workspace:')
      ? 'workspace:' + raw
      : raw
    : '';
}
export function validateShard(data: unknown): CatalogShard {
  const fail = () => {
    throw new Error('Invalid catalog file. Regenerate it with the Yggdrasil CLI.');
  };
  const s = data as CatalogShard;
  if (
    !s ||
    s.format !== 1 ||
    !catalogId(s.id) ||
    !Number.isSafeInteger(s.created) ||
    s.created <= 0 ||
    s.created > 8640000000000000 ||
    ![s.files, s.symbols].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e9) ||
    typeof s.partial !== 'boolean' ||
    !Array.isArray(s.packages) ||
    s.packages.length > 1000 ||
    !Array.isArray(s.definitions) ||
    s.definitions.length > 4000
  )
    fail();
  let edges = 0;
  const paths = new Set<string>();
  const packages = s.packages.map((p) => {
    if (
      !p ||
      !validReviewPath(p.path) ||
      p.path.length > 512 ||
      !/(^|\/)package\.json$/.test(p.path) ||
      paths.has(p.path) ||
      !validPackage(p.name) ||
      typeof p.version !== 'string' ||
      (p.version !== '' && semver.valid(p.version) !== p.version) ||
      !Array.isArray(p.requires) ||
      (edges += p.requires.length) > 10000
    )
      fail();
    paths.add(p.path);
    return {
      path: p.path,
      name: p.name,
      version: p.version,
      requires: p.requires.map((r) => {
        if (!r || !validPackage(r.name) || publicRange(r.range) !== r.range) fail();
        return { name: r.name, range: r.range };
      }),
    };
  });
  const definitions = s.definitions.map((d) => {
    if (!validDefinition(d)) fail();
    return { name: d.name, path: d.path, line: d.line };
  });
  return {
    format: 1,
    id: s.id,
    created: s.created,
    files: s.files,
    symbols: s.symbols,
    partial: s.partial,
    packages,
    definitions,
  };
}

export function dependencyMap(shards: CatalogShard[]) {
  const modules = shards.flatMap((s) => s.packages.map((p) => ({ ...p, repo: s.id })));
  const providers = new Map<string, Module[]>(),
    requests = new Map<string, { consumer: Module; range: string }[]>();
  for (const mod of modules) {
    if (!providers.has(mod.name)) providers.set(mod.name, []);
    providers.get(mod.name)!.push(mod);
    for (const { name, range } of mod.requires) {
      if (!requests.has(name)) requests.set(name, []);
      requests.get(name)!.push({ consumer: mod, range });
    }
  }
  function dependents(mod: Module): Dependency[] {
    const candidates = providers.get(mod.name) ?? [];
    return (requests.get(mod.name) ?? []).map(({ consumer, range }) => {
      const local = range.startsWith('workspace:');
      const constraint = local ? range.slice('workspace:'.length) : range;
      let status: Dependency['status'];
      if (candidates.length !== 1) status = 'ambiguous';
      else if (local && consumer.repo !== mod.repo) status = 'unknown';
      else if (local && ['*', '^', '~'].includes(constraint)) status = 'compatible';
      else if (!constraint || !mod.version) status = 'unknown';
      else status = semver.satisfies(mod.version, constraint) ? 'compatible' : 'mismatch';
      return { consumer, requested: range, status };
    });
  }
  function impact(start: Module) {
    const seen = new Set([start]),
      queue = [start];
    const paths: { consumer: Module; via: string; depth: number }[] = [];
    const depths = new Map([[start, 0]]);
    for (const provider of queue) {
      const depth = depths.get(provider)! + 1;
      if (providers.get(provider.name)?.length !== 1) continue;
      for (const { consumer, status } of dependents(provider)) {
        if (status !== 'compatible' || seen.has(consumer)) continue;
        if (seen.size >= 501) return { paths, partial: true };
        seen.add(consumer);
        queue.push(consumer);
        depths.set(consumer, depth);
        paths.push({ consumer, via: provider.name, depth });
      }
    }
    return { paths, partial: false };
  }
  return { modules, dependents, impact };
}

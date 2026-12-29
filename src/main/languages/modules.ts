import { posix as path } from 'node:path';
import ts from 'typescript';
import { ancestors, UniquePaths } from './lookup.js';
import type { Workspace } from './registry.js';

// The renderer worker cannot import node:module. Vite supplies the same
// bare names as the desktop runtime, excluding node:-only specifiers.
declare const __YGGDRASIL_NODE_BUILTINS__: string[];
const nodeBuiltins = new Set(
  typeof __YGGDRASIL_NODE_BUILTINS__ === 'undefined'
    ? process.getBuiltinModule('node:module').builtinModules
    : __YGGDRASIL_NODE_BUILTINS__,
);

const suffixes = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.d.ts', '.json'];
const replacements = new Map([
  ['.js', ['.ts', '.tsx', '.d.ts', '.jsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
]);

type Manifest = Record<string, unknown>;
function record(value: unknown): Manifest | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Manifest;
}
function bounded(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096;
}

// Conditions are ordered. A nested branch without a matching condition
// permits the next sibling, while an explicit null blocks all fallbacks.
function selectExport(value: unknown, loader: string, depth = 0): string | null | undefined {
  if (typeof value === 'string' || value === null) return value;
  const conditions = record(value);
  if (!conditions || depth >= 16) return null;
  for (const key of Object.keys(conditions)) {
    if (key !== 'node' && key !== loader && key !== 'default') continue;
    const selected = selectExport(conditions[key], loader, depth + 1);
    if (selected !== undefined) return selected;
  }
}

function aliasConfig(config: Manifest, directory: string) {
  const options = record(config.compilerOptions);
  const base = bounded(options?.baseUrl) ? path.join(directory, options.baseUrl) : undefined;
  const exact = new Map<string, string[]>();
  const wildcard: { prefix: string; suffix: string; targets: string[] }[] = [];
  const paths = record(options?.paths);
  for (const [key, value] of Object.entries(paths ?? {})) {
    if (!bounded(key) || !Array.isArray(value)) continue;
    const targets = value.filter(bounded).slice(0, 16);
    const [prefix, suffix, extra] = key.split('*');
    if (suffix === undefined) exact.set(prefix, targets);
    else if (extra === undefined && wildcard.length < 1024) wildcard.push({ prefix, suffix, targets });
  }
  wildcard.sort((a, b) => b.prefix.length - a.prefix.length);
  let parent: string | undefined;
  if (bounded(config.extends) && config.extends.startsWith('.')) {
    const root = path.join(directory, config.extends);
    parent = root.endsWith('.json') ? root : root + '.json';
  }
  return { base, directory, exact, wildcard, parent, hasPaths: !!paths };
}

type Config = ReturnType<typeof aliasConfig>;

function aliasMatch(config: Config, id: string) {
  const exact = config.exact.get(id);
  if (exact) return exact;
  for (const { prefix, suffix, targets } of config.wildcard) {
    if (id.length < prefix.length + suffix.length || !id.startsWith(prefix) || !id.endsWith(suffix)) continue;
    const match = id.slice(prefix.length, id.length - suffix.length);
    return targets.map((entry) => entry.replace('*', () => match));
  }
}

export function resolveJavaScript({ paths, files, readConfig }: Workspace) {
  const packages = new UniquePaths();
  const manifests = new Map<string, Manifest>();
  const configs = new Map<string, Config>();
  for (const file of paths) {
    const name = path.basename(file);
    if (!['package.json', 'tsconfig.json', 'jsconfig.json'].includes(name)) continue;
    const text = readConfig(file);
    if (!text) continue;
    const dir = path.dirname(file) === '.' ? '' : path.dirname(file);
    try {
      if (name === 'package.json') {
        const manifest = record(JSON.parse(text));
        if (!manifest) continue;
        manifests.set(dir, manifest);
        if (bounded(manifest.name)) packages.add(manifest.name, dir);
      } else {
        const parsed = ts.parseConfigFileTextToJson(file, text);
        if (!parsed.error && record(parsed.config)) configs.set(file, aliasConfig(parsed.config, dir));
      }
    } catch {
      // Broken manifests must not prevent navigation by relative path.
    }
  }

  function findFile(base: string) {
    if (files.has(base)) return base;
    const ext = path.extname(base);
    for (const alt of replacements.get(ext) ?? []) {
      const file = base.slice(0, -ext.length) + alt;
      if (files.has(file)) return file;
    }
    for (const suffix of suffixes) {
      if (files.has(base + suffix)) return base + suffix;
    }
  }

  function findEntry(base: string, loader: string, subpath?: string) {
    const pkg = manifests.get(base);
    if (pkg) {
      // A named package's exports are an allowlist. Missing subpaths,
      // explicit nulls and unmatched loader conditions are terminal.
      if (subpath !== undefined && pkg.exports != null) {
        const map = record(pkg.exports);
        const isSubpathMap = map && Object.keys(map).some((key) => key.startsWith('.'));
        const exported = isSubpathMap
          ? map[subpath ? './' + subpath : '.']
          : subpath
            ? undefined
            : pkg.exports;
        const entry = selectExport(exported, loader);
        if (!bounded(entry) || !entry.startsWith('./') || entry.split('/').includes('..')) return;
        return findFile(path.join(base, entry));
      }
      const options: unknown[] = [];
      if (!subpath) {
        if (loader === 'require') options.push(pkg.main, pkg.source, pkg.types);
        else options.push(pkg.source, pkg.module, pkg.main, pkg.types);
      }
      for (const entry of options) {
        if (!bounded(entry)) continue;
        const match = findFile(path.join(base, entry));
        if (match) return match;
      }
    }
    // An empty package subpath already identifies a directory. A sibling
    // with the same basename is only eligible for a path-based lookup.
    const dir = path.join(base, subpath ?? '');
    return (
      (subpath === '' ? undefined : findFile(dir)) ??
      findFile(path.join(dir, 'index')) ??
      findFile(path.join(dir, 'src/index'))
    );
  }

  function findAlias(from: string, id: string, loader: string) {
    for (const dir of ancestors(from)) {
      let current =
        configs.get(path.join(dir, 'tsconfig.json')) ?? configs.get(path.join(dir, 'jsconfig.json'));
      if (!current) continue;
      let base: string | undefined;
      let aliases: Config | undefined;
      const seen = new Set<Config>();
      while (current && !seen.has(current) && seen.size < 16) {
        seen.add(current);
        base ??= current.base;
        if (current.hasPaths) aliases ??= current;
        current = current.parent ? configs.get(current.parent) : undefined;
      }
      if (aliases) {
        for (const entry of aliasMatch(aliases, id) ?? []) {
          const file = findEntry(path.join(base ?? aliases.directory, entry), loader);
          if (file) return file;
        }
      }
      if (base) return findEntry(path.join(base, id), loader);
      break;
    }
  }

  return (from: string, raw: string, member?: string) => {
    const loader = member === 'require' ? 'require' : 'import';
    const id = raw.split('?')[0];
    if (!id || id.startsWith('/') || id.includes(':') || id.includes('\\')) return;
    if (id.startsWith('./') || id.startsWith('../') || id === '.' || id === '..') {
      const file = path.join(path.dirname(from), id);
      return findFile(file) ?? findEntry(file, loader);
    }
    if (nodeBuiltins.has(id)) return;
    if (configs.size) {
      const file = findAlias(from, id, loader);
      if (file) return file;
    }
    const parts = id.split('/');
    const name = parts.splice(0, id.startsWith('@') ? 2 : 1).join('/');
    const pkg = packages.get(name);
    if (pkg !== undefined) return findEntry(pkg, loader, parts.join('/'));
  };
}

import { packageExport } from '../../shared/packageExports.js';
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

const runtimeSuffixes = ['.js', '.json', '.node'];
const suffixes = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.d.ts', '.json'];
const replacements = new Map([
  ['.js', ['.ts', '.tsx', '.d.ts', '.jsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
]);

type Loader = 'import' | 'require' | 'commonjs';
type Manifest = Record<string, unknown>;
function record(value: unknown): Manifest | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Manifest;
}
function bounded(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096;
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
    // Keep "." for the root, matching path.join when a relative import reaches it.
    const dir = path.dirname(file);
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

  function findTarget(base: string) {
    if (files.has(base)) return base;
    const ext = path.extname(base);
    for (const alt of replacements.get(ext) ?? []) {
      const file = base.slice(0, -ext.length) + alt;
      if (files.has(file)) return file;
    }
  }

  function findFile(base: string, runtime = false) {
    if (runtime) {
      if (files.has(base)) return base;
    } else {
      const target = findTarget(base);
      if (target) return target;
    }
    for (const suffix of runtime ? runtimeSuffixes : suffixes) {
      if (files.has(base + suffix)) return base + suffix;
    }
  }

  function findDirectory(base: string, loader: Loader, runtime = false) {
    const pkg = manifests.get(base);
    if (pkg) {
      const entries = runtime
        ? [pkg.main]
        : loader === 'import'
          ? [pkg.source, pkg.module, pkg.main]
          : [pkg.main, pkg.source];
      for (const entry of entries) {
        if (!bounded(entry)) continue;
        const target = path.join(base, entry);
        // A main of "." refers to this directory, never a sibling file.
        if (target === base) {
          if (entry === pkg.main) break;
          continue;
        }
        const match =
          findFile(target, runtime) ??
          (entry === pkg.main ? findFile(path.join(target, 'index'), runtime) : undefined);
        if (match) return match;
      }
    }
    // The runtime only tries actual index files before source-only hints.
    const index = path.join(base, 'index');
    if (runtime) {
      for (const ext of runtimeSuffixes) if (files.has(index + ext)) return index + ext;
      return;
    }
    return (
      findFile(index) ??
      (pkg && bounded(pkg.types) ? findFile(path.join(base, pkg.types)) : undefined) ??
      findFile(path.join(base, 'src/index'))
    );
  }

  function findEntry(base: string, loader: Loader, request = base) {
    // Final dot segments and named package roots force directory lookup.
    const directory = base.endsWith('/') || /(?:^|\/)\.{1,2}$/.test(request);
    if (base.endsWith('/')) base = base.slice(0, -1);
    function lookup(runtime: boolean) {
      return (directory ? undefined : findFile(base, runtime)) ?? findDirectory(base, loader, runtime);
    }
    // A plain CommonJS caller tries runtime files and directories before
    // heuristic TS/bundler candidates. Preserve TS import-assignment lookup.
    return (loader === 'commonjs' ? lookup(true) : undefined) ?? lookup(false);
  }

  function findAlias(from: string, id: string, loader: Loader) {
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
    const loader = member !== 'require' ? 'import' : /\.[cm]?js$/i.test(from) ? 'commonjs' : 'require';
    const id = raw.split('?')[0];
    if (!id || id.startsWith('/') || id.includes(':') || id.includes('\\')) return;
    if (id.startsWith('./') || id.startsWith('../') || id === '.' || id === '..') {
      const file = path.join(path.dirname(from), id);
      return findEntry(file, loader, id);
    }
    if (nodeBuiltins.has(id)) return;
    if (configs.size) {
      const file = findAlias(from, id, loader);
      if (file) return file;
    }
    const parts = id.split('/');
    const name = parts.splice(0, id.startsWith('@') ? 2 : 1).join('/');
    const pkg = packages.get(name);
    if (pkg === undefined) return;
    const subpath = parts.join('/');
    const exports = manifests.get(pkg)?.exports;
    if (exports != null) {
      // A trailing slash denotes a subpath, not the exported package root.
      if (id.endsWith('/')) return;
      const entry = packageExport(exports, loader === 'import' ? 'import' : 'require', subpath);
      return entry && findTarget(path.join(pkg, entry));
    }
    // Legacy subpaths have their own file and directory lookup, including
    // a nested package.json. The named root already identifies a directory.
    return subpath ? findEntry(path.join(pkg, subpath), loader, subpath) : findEntry(pkg, loader, '.');
  };
}

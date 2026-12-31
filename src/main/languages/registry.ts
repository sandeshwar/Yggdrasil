import { posix as path } from 'node:path';
import { isAsset } from '../../shared/unresolved.js';
import type { Binding, Usage } from '../../shared/symbolImpact.js';

export interface Definition {
  name: string;
  kind: string;
  line: number;
}

export interface Dependency {
  specifier: string;
  /** Additional resolver hint, kept separate from the written specifier. */
  member?: string;
  typeOnly?: boolean;
  line: number;
}

export interface Analysis {
  symbols: Definition[];
  imports: Dependency[];
  /** Names bound by the import at the same position. A gap means unknown. */
  bindings?: (Binding[] | undefined)[];
  /** How top-level declarations use each other. */
  usage?: Usage;
}

export type Resolver = {
  (from: string, specifier: string, member?: string): string | undefined;
  /** Whether an unresolved specifier names something inside the workspace. */
  local?(from: string, specifier: string): boolean;
};

export interface Workspace {
  readonly paths: readonly string[];
  readonly files: ReadonlySet<string>;
  /** The host controls all reads. Only request project manifests already in files. */
  readConfig(path: string): string | undefined;
}

/** Plugins are trusted application code, never loaded from a scanned project. */
export interface LanguagePlugin {
  readonly name: string;
  readonly extensions: readonly string[];
  readonly filenames?: readonly string[];
  analyze?(path: string, source: string): Analysis;
  createResolver?(workspace: Workspace): Resolver;
}

function validate(results: Analysis): Analysis {
  const validLine = (n: number) => Number.isSafeInteger(n) && n > 0;
  const validText = (value: string, limit: number) =>
    typeof value === 'string' && value.length > 0 && value.length <= limit && !value.includes('\0');
  const { bindings, usage } = results;
  const kept: Analysis['bindings'] = [];
  const imports = results.imports.filter(({ specifier, member, typeOnly, line }, i) => {
    const valid =
      validText(specifier, 2048) &&
      validLine(line) &&
      (member === undefined || validText(member, 2048)) &&
      (typeOnly === undefined || typeof typeOnly === 'boolean');
    if (valid) kept.push(bindings?.[i]);
    return valid;
  });
  return {
    symbols: results.symbols.filter(
      ({ name, kind, line }) => validText(name, 512) && validText(kind, 64) && validLine(line),
    ),
    imports,
    ...(bindings ? { bindings: kept } : {}),
    ...(usage ? { usage } : {}),
  };
}

export function createRegistry(plugins: readonly LanguagePlugin[]) {
  const extensions = new Map<string, LanguagePlugin>();
  const filenames = new Map<string, LanguagePlugin>();
  const names = new Set<string>();

  function register(key: string, plugin: LanguagePlugin, map: Map<string, LanguagePlugin>) {
    if (map.has(key)) throw new Error('Conflicting language rule: ' + key);
    map.set(key, plugin);
  }

  for (const input of plugins) {
    const plugin = Object.freeze({ ...input });
    if (
      typeof plugin.name !== 'string' ||
      !plugin.name.trim() ||
      names.has(plugin.name) ||
      !Array.isArray(plugin.extensions) ||
      (plugin.filenames !== undefined && !Array.isArray(plugin.filenames)) ||
      (!plugin.extensions.length && !plugin.filenames?.length) ||
      (plugin.analyze !== undefined && typeof plugin.analyze !== 'function') ||
      (plugin.createResolver !== undefined && typeof plugin.createResolver !== 'function')
    ) {
      throw new Error('Invalid or duplicate language plugin: ' + plugin.name);
    }
    names.add(plugin.name);
    for (const ext of plugin.extensions) {
      if (typeof ext !== 'string' || !/^\.[a-z0-9_-]+$/.test(ext))
        throw new Error('Invalid language extension: ' + ext);
      register(ext, plugin, extensions);
    }
    for (const file of plugin.filenames ?? []) {
      if (typeof file !== 'string' || !file || file.includes('/'))
        throw new Error('Invalid language filename: ' + file);
      register(file, plugin, filenames);
    }
  }

  function lookup(file: string) {
    return filenames.get(path.basename(file)) ?? extensions.get(path.extname(file).toLowerCase());
  }

  function createResolver(paths: readonly string[], readConfig?: Workspace['readConfig']): Resolver {
    const files = new Set(paths);
    const workspace: Workspace = {
      paths,
      files,
      readConfig(file) {
        if (!files.has(file)) return;
        const data = readConfig?.(file);
        if (data && data.length <= 512 * 1024) return data;
      },
    };
    // Build each language's lookup tables only on its first edge. Several
    // languages may share a resolver, e.g. TS and JS in a mixed project.
    const resolvers = new Map<NonNullable<LanguagePlugin['createResolver']>, Resolver>();
    const resolverFor = (from: string) => {
      const factory = lookup(from)?.createResolver;
      if (!factory) return;
      let resolve = resolvers.get(factory);
      if (!resolve) {
        resolve = factory(workspace);
        resolvers.set(factory, resolve);
      }
      return resolve;
    };
    return Object.assign(
      (from: string, specifier: string, member?: string) => {
        if (!specifier || specifier.length > 2048) return;
        const target = resolverFor(from)?.(from, specifier, member);
        return target && files.has(target) ? target : undefined;
      },
      {
        local(from: string, specifier: string) {
          if (isAsset(specifier)) return false;
          const resolve = resolverFor(from);
          if (!resolve) return false;
          return resolve.local ? resolve.local(from, specifier) : /^\.{1,2}\//.test(specifier);
        },
      },
    );
  }

  return Object.freeze({
    languageFor: (file: string) => lookup(file)?.name ?? 'Text',
    analyze(file: string, source: string): Analysis {
      const plugin = lookup(file);
      if (!plugin?.analyze) return { symbols: [], imports: [] };
      return validate(plugin.analyze(file, source));
    },
    createResolver,
  });
}

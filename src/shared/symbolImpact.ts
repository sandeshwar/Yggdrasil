import type { Neighbors } from './traversal.js';
import { gapsFor, type GapIndex, type Gaps } from './unresolved.js';

/**
 * How one import uses its target. name is an export of the target, "*" for the
 * whole namespace or "" when the module is only evaluated. local is the
 * identifier it binds and as is the name it is exported again under. A Python
 * name can also be a module of its own, found at a path ending in module. A
 * local "*" binds every name of the target.
 */
export type Binding = { name: string; local?: string; as?: string; module?: string };

/** A top-level declaration or statement and the top-level names it mentions. */
export type Unit = {
  names: string[];
  refs: string[];
  /** Other top-level names this unit assigns to or mutates. */
  writes?: string[];
  /** Runs when the module is evaluated and does more than declare its names. */
  statement?: true;
  start: number;
  end: number;
};
export type Usage = {
  units: Unit[];
  /** Exported name, then the local name behind it. */
  exports: [string, string][];
  /** Exports are assigned at runtime and cannot be listed. */
  open?: true;
};

export type Importer = { path: string; line: number; typeOnly: boolean; names?: Binding[] };
export interface SymbolIndex extends Neighbors {
  /** Undefined for languages without declaration-level facts. */
  usage(path: string): Usage | undefined;
  importers(path: string, limit: number): Importer[];
}

export type Seed = {
  path: string;
  /** Top-level names that changed. Omit to treat the whole file as changed. */
  names?: string[];
  /** Exported names that were removed or now lead somewhere else. */
  exports?: string[];
  /** A top-level statement changed, so every file that loads this one may behave differently. */
  effects?: boolean;
};
export type SymbolHit = {
  path: string;
  depth: number;
  line: number;
  symbols: { name: string; line: number }[];
  /** The seed file this was first reached from. */
  from: string;
  /** No declaration-level facts. Every export of the file was followed. */
  wholeFile?: true;
};
export type SymbolImpact = { affected: SymbolHit[]; truncated: boolean };

type State = {
  hit: SymbolHit;
  locals: Set<string>;
  passed: Set<string>;
  all: boolean;
  effects: boolean;
  /** A statement that runs when the file loads has changed or uses a change. */
  reloaded: boolean;
  sent: Set<string>;
  /** Uses or passes on a change. Importing a namespace alone does neither. */
  used: boolean;
  /** The file this was first reached from. */
  via?: State;
};
const FANOUT = 500;
const SYMBOLS = 12;
const ALL = '*';

/** Direct and indirect uses inside one file. Mutates state until nothing changes. */
function settle(usage: Usage, state: State) {
  const { locals } = state;
  // Whoever reads an attribute of a changed name uses the change.
  const change = (name: string) => locals.add(name).add(name + '.*');
  const touches = (ref: string) => {
    if (locals.has(ref)) return true;
    const dot = ref.indexOf('.');
    return dot > 0 && locals.has(ref.slice(0, dot) + '.*');
  };
  const pending = new Set(usage.units);
  for (let changed = true; changed;) {
    changed = false;
    for (const unit of pending) {
      if (!unit.names.some((name) => locals.has(name)) && !unit.refs.some(touches)) continue;
      pending.delete(unit);
      changed = true;
      unit.names.forEach(change);
      // Calling into a namespace leaves its other members alone.
      for (const name of unit.writes ?? []) locals.add(name);
      state.used = true;
      if (unit.statement) state.effects = state.reloaded = true;
      const { symbols } = state.hit;
      for (const name of unit.names)
        if (symbols.length < SYMBOLS && !symbols.some((s) => s.name === name))
          symbols.push({ name, line: unit.start });
    }
  }
}

/** Whether a Python file is the module a/b, as a/b.py or a/b/__init__.py. */
function isModule(path: string, module: string) {
  const stem = path.replace(/(?:\/__init__)?\.py[iw]?$/, '');
  return stem === module || stem.endsWith('/' + module);
}

function exported(usage: Usage | undefined, state: State) {
  if (state.all || !usage) return new Set([ALL]);
  const result = new Set(state.passed);
  if (usage.open && (state.locals.size || state.effects)) result.add(ALL);
  for (const [name, local] of usage.exports) if (state.locals.has(local)) result.add(name);
  return result;
}

/**
 * Follow changed declarations through the files that import them by name.
 * Unknown bindings widen to the whole file, so an answer can include too much
 * but does not silently drop a file the import graph would have reached.
 */
export function symbolImpact(
  index: SymbolIndex,
  seeds: Seed[],
  options: { excludeTypes?: boolean; limit?: number } = {},
): SymbolImpact {
  const { excludeTypes = false, limit = 1500 } = options;
  const files = new Map<string, State>();
  const queue: string[] = [];
  const queued = new Set<string>();
  const starts = new Set(seeds.map((seed) => seed.path));
  let truncated = false;
  let budget = limit * 8;
  function visit(path: string) {
    if (queued.has(path)) return;
    queued.add(path);
    queue.push(path);
  }
  function open(path: string, depth: number, line: number, from: string, via?: State) {
    let state = files.get(path);
    if (!state) {
      state = {
        hit: { path, depth, line, symbols: [], from },
        locals: new Set(),
        passed: new Set(),
        all: false,
        effects: false,
        reloaded: false,
        sent: new Set(),
        used: false,
        via,
      };
      files.set(path, state);
    }
    return state;
  }
  for (const seed of seeds) {
    const state = open(seed.path, 0, 1, seed.path);
    if (!seed.names) state.all = state.effects = true;
    for (const name of seed.names ?? []) state.locals.add(name).add(name + '.*');
    for (const name of seed.exports ?? []) state.passed.add(name);
    if (seed.effects) state.effects = state.reloaded = true;
    visit(seed.path);
  }
  for (let i = 0; i < queue.length; i++) {
    const path = queue[i];
    queued.delete(path);
    const state = files.get(path)!;
    const usage = index.usage(path);
    if (usage) settle(usage, state);
    else state.all = true;
    if (state.all) {
      state.effects = true;
      state.hit.wholeFile = true;
    }
    const names = exported(usage, state);
    if (state.effects) names.add('');
    const fresh = [...names].filter((name) => !state.sent.has(name));
    if (!fresh.length) continue;
    for (const name of fresh) state.sent.add(name);
    const importers = index.importers(path, FANOUT + 1);
    if (importers.length > FANOUT) truncated = true;
    for (const { path: next, line, typeOnly, names: bindings } of importers.slice(0, FANOUT)) {
      if (excludeTypes && typeOnly) continue;
      if (--budget < 0) return finish(true);
      // Nothing says which exports a changed statement influences. An erased
      // type import never runs it.
      const every = names.has(ALL) || (state.reloaded && !typeOnly);
      const taken = (name: string) => every || names.has(name);
      const locals: string[] = [];
      const passed: string[] = [];
      let whole = !bindings;
      let used = whole || every || names.has('');
      for (const { name, local, as, module } of bindings ?? []) {
        if (name === '*' || (module && isModule(path, module))) {
          const shared = [...names].filter((item) => item && item !== ALL);
          if (as === '*') {
            if (every) passed.push(ALL);
            if (every && local) locals.push('@*');
            // JavaScript leaves out the default export. In Python it is a name like any other.
            passed.push(...shared.filter((item) => local || item !== 'default'));
            if (local) for (const item of shared) locals.push(item, item + '.*');
          } else if (every || shared.length) {
            if (as) passed.push(as);
            if (local) locals.push(local, ...(every ? [local + '.*'] : shared.map((s) => local + '.' + s)));
          }
        }
        if (name !== '*' && taken(name)) {
          used = true;
          if (as) passed.push(as);
          if (local) locals.push(local, local + '.*');
        }
      }
      if (!whole && !locals.length && !passed.length) continue;
      if (!files.has(next) && files.size >= limit) {
        truncated = true;
        continue;
      }
      const target = open(next, state.hit.depth + 1, line, state.hit.from, state);
      if (used || passed.length) target.used = true;
      let grew = false;
      if (whole && !target.all) grew = target.all = true;
      for (const name of locals) {
        if (!target.locals.has(name)) grew = true;
        target.locals.add(name);
      }
      for (const name of passed) {
        if (!target.passed.has(name)) grew = true;
        target.passed.add(name);
      }
      if (grew) visit(next);
    }
  }
  return finish(truncated);

  function finish(truncated: boolean): SymbolImpact {
    // Keep the files on the way to a use, so every route can be followed.
    const reached = new Set<State>();
    for (const state of files.values())
      if (state.used || state.all)
        for (let at: State | undefined = state; at && !reached.has(at); at = at.via) reached.add(at);
    const affected = [...files.values()]
      .filter((state) => reached.has(state) && !starts.has(state.hit.path))
      .map((state) => state.hit);
    affected.sort((a, b) => a.depth - b.depth);
    return { affected, truncated };
  }
}

/** Top-level names behind a declared symbol, which can be a class member. */
export function resolveSymbol(usage: Usage, symbols: { name: string; line: number }[], name: string) {
  if (usage.units.some((unit) => unit.names.includes(name))) return [name];
  const alias = usage.exports.filter(([exported]) => exported === name).map(([, local]) => local);
  if (alias.length) return alias;
  const member = name.slice(name.lastIndexOf('.') + 1);
  const owners = new Set<string>();
  for (const symbol of symbols) {
    if (symbol.name !== member) continue;
    for (const unit of usage.units)
      if (unit.start <= symbol.line && symbol.line <= unit.end) unit.names.forEach((n) => owners.add(n));
  }
  const parent = name.slice(0, Math.max(0, name.lastIndexOf('.')));
  return [...owners].filter((owner) => !parent || owner === parent);
}

export type SymbolImpactResult = SymbolImpact & {
  path: string;
  symbol: string;
  /** Top-level names the search started from. Empty if only the file is known. */
  names: string[];
  gaps?: Gaps;
};
export type NamedIndex = SymbolIndex &
  GapIndex & { detail(path: string): { symbols: { name: string; line: number }[] } };

/** Files that use one declaration. Throws if the file declares no such name. */
export function usesOf(index: NamedIndex, path: string, symbol: string, excludeTypes = false) {
  const { symbols } = index.detail(path);
  const usage = index.usage(path);
  const names = usage ? resolveSymbol(usage, symbols, symbol) : [];
  if (!names.length && (usage || !symbols.some((item) => item.name === symbol)))
    throw new Error('This file does not declare ' + symbol.slice(0, 80) + ' at the top level.');
  const graph = symbolImpact(index, [{ path, ...(names.length ? { names } : {}) }], { excludeTypes });
  const gaps = gapsFor(index, [path, ...graph.affected.map((item) => item.path)]);
  const result: SymbolImpactResult = { path, symbol, names, ...graph, ...(gaps ? { gaps } : {}) };
  return result;
}

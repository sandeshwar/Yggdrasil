import type { ZoomLevel } from './map/SemanticMap';
import type { Filter } from './map/filters';
import type { Graph, Workspace } from '../shared/platform';
import type { View } from './ui';
import type { CssSeverity } from '../shared/cssParity/types';

export type ParityFilters = {
  anchor?: { fingerprint: string; preview: boolean };
  dir: string;
  severity: CssSeverity | '';
  rule: string;
  search: string;
  page: number;
};

export type Location = {
  // A partial delta may omit either path. Check lazily when this entry is active.
  validate?: boolean;
  timeline?: boolean;
  evolution?: boolean;
  simulation?: boolean;
  boundaries?: boolean;
  cssParity?: boolean;
  parityFilters?: ParityFilters;
  github?: boolean;
  activity?: boolean;
  live?: boolean;
  reviewRange?: { base: string; head: string };
  comparison?: { base: string; head: string };
  zoom?: ZoomLevel;
  path: string;
  view: View;
  flowSymbol?: string;
  line: number;
  root: string | null;
  depth: number;
  filter?: Filter;
  dir?: string;
  route?: Graph;
  grouped?: boolean;
  excludeTypes?: boolean;
  impactFilters?: { filter: string; scope: string; symbol?: string };
  folder?: string;
};
export type Navigation = { entries: Location[]; cursor: number };
type Action = { reindex: Workspace } | { move: number } | { to: Partial<Location>; replace?: boolean };
export function initial(path: string): Navigation {
  return { entries: [{ path, view: 'Map', line: 1, root: path, depth: 1 }], cursor: 0 };
}
export function navigate(state: Navigation, action: Action): Navigation {
  if ('reindex' in action) {
    // Every route contains a graph from the previous index, including those
    // reachable only through Back or Forward. Fall back to the live map scope.
    const { entry, changes } = action.reindex;
    const removed = new Set(changes?.removed);
    const incomplete =
      !changes || changes.total > changes.added.length + changes.modified.length + changes.removed.length;
    const entries = state.entries.map((row) => {
      if (!row.path || !entry || removed.has(row.path)) {
        const path = entry ?? '';
        return {
          ...row,
          path,
          root: path,
          validate: undefined,
          line: 1,
          zoom: undefined,
          flowSymbol: undefined,
          impactFilters: undefined,
          comparison: undefined,
          route: undefined,
        };
      }
      const root = row.root && removed.has(row.root) ? row.path : row.root;
      // Symbol IDs can change when declarations move within the target file.
      const flowSymbol = incomplete || changes?.modified.includes(row.path) ? undefined : row.flowSymbol;
      return row.route || root !== row.root || incomplete || row.flowSymbol !== flowSymbol
        ? { ...row, root, flowSymbol, route: undefined, validate: incomplete || row.validate }
        : row;
    });
    return { ...state, entries };
  }
  if ('move' in action)
    return { ...state, cursor: Math.max(0, Math.min(state.cursor + action.move, state.entries.length - 1)) };
  const current = state.entries[state.cursor];
  const next = { ...current, ...action.to };
  if (next.view !== 'Impact' || next.path !== current.path) next.impactFilters = undefined;
  if (next.view !== 'Flow' || next.path !== current.path || next.line !== current.line)
    next.flowSymbol = next.view === 'Flow' ? action.to.flowSymbol : undefined;
  if ((Object.keys(next) as (keyof Location)[]).every((k) => current[k] === next[k])) return state;
  if (action.replace)
    return { ...state, entries: state.entries.map((row, i) => (state.cursor === i ? next : row)) };
  const entries = [...state.entries.slice(0, state.cursor + 1).slice(-99), next];
  return { entries, cursor: entries.length - 1 };
}

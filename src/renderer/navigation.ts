import type { ZoomLevel } from './map/SemanticMap';
import type { Filter } from './map/filters';
import type { Graph } from '../shared/platform';
import type { View } from './ui';

export type Location = {
  timeline?: boolean;
  evolution?: boolean;
  simulation?: boolean;
  boundaries?: boolean;
  github?: boolean;
  activity?: boolean;
  live?: boolean;
  reviewRange?: { base: string; head: string };
  comparison?: { base: string; head: string };
  zoom?: ZoomLevel;
  path: string;
  view: View;
  line: number;
  root: string | null;
  depth: number;
  filter?: Filter;
  dir?: string;
  route?: Graph;
  grouped?: boolean;
  excludeTypes?: boolean;
  folder?: string;
};
export type Navigation = { entries: Location[]; cursor: number };
type Action = { move: number } | { to: Partial<Location>; replace?: boolean };
export function initial(path: string): Navigation {
  return { entries: [{ path, view: 'Map', line: 1, root: path, depth: 1 }], cursor: 0 };
}
export function navigate(state: Navigation, action: Action): Navigation {
  if ('move' in action)
    return { ...state, cursor: Math.max(0, Math.min(state.cursor + action.move, state.entries.length - 1)) };
  const current = state.entries[state.cursor];
  const next = { ...current, ...action.to };
  if ((Object.keys(next) as (keyof Location)[]).every((k) => current[k] === next[k])) return state;
  if (action.replace)
    return { ...state, entries: state.entries.map((row, i) => (state.cursor === i ? next : row)) };
  const entries = [...state.entries.slice(0, state.cursor + 1).slice(-99), next];
  return { entries, cursor: entries.length - 1 };
}

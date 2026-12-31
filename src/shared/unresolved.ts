import { EXCLUDED_FILE } from './exclusions.js';

/** An import that names something in this workspace but leads to no indexed file. */
export type Unresolved = { path: string; line: number; specifier: string };
export type Gaps = {
  /** All such imports in the workspace. */
  total: number;
  /** Those whose name could refer to a file in this answer. */
  possible: Unresolved[];
};
export interface GapIndex {
  unresolved(limit: number): Unresolved[];
  summary(): { unresolved?: number };
}

/** Images, fonts and other files the index leaves out are not missing links. */
export function isAsset(specifier: string) {
  const name = specifier.split(/[?#]/)[0].split('/').pop()!;
  return EXCLUDED_FILE.test(name) || /\.(?:avif|mp[34]|webm|ogg|wav|otf|eot|glb|gltf|node)$/i.test(name);
}

const stem = (file: string) => file.replace(/(?:\.d)?\.[\w-]+$/, '').toLowerCase();
// An index file is usually imported by the name of its folder.
function names(path: string) {
  const parts = path.split('/').filter((part) => part && !/^\.+$/.test(part));
  const last = stem(parts.pop() ?? '');
  return last === 'index' && parts.length ? [last, parts.pop()!.toLowerCase()] : [last];
}

export function gapsFor(index: GapIndex, paths: Iterable<string>, limit = 5): Gaps | undefined {
  const total = index.summary().unresolved ?? 0;
  if (!total) return;
  const wanted = new Set([...paths].flatMap(names).filter((name) => name !== 'index'));
  const possible: Unresolved[] = [];
  for (const item of index.unresolved(5000)) {
    if (possible.length >= limit) break;
    if (names(item.specifier.replace(/^#/, '')).some((name) => wanted.has(name))) possible.push(item);
  }
  return { total, possible };
}

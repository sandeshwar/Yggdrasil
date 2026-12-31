import { posix as path } from 'node:path';

/**
 * Manifests a resolver may read. A change to any of them can redirect imports
 * in unchanged files. TypeScript projects commonly keep shared aliases in
 * tsconfig.base.json or a referenced tsconfig.app.json.
 */
const resolverConfig =
  /^(?:[jt]sconfig(?:\.[\w-]+)*\.json|package\.json|go\.mod|Cargo\.toml|composer\.json)$/;
export function isResolverConfig(file: string) {
  return resolverConfig.test(path.basename(file));
}

/** Walk ancestors within the repository. Stop even on malformed or absolute input. */
export function* ancestors(file: string) {
  let dir = path.dirname(file);
  while (dir !== '.' && dir !== '/' && dir !== '..') {
    yield dir;
    dir = path.dirname(dir);
  }
  yield '';
}

/** Duplicated import keys are ambiguous. Never let traversal order pick a winner. */
export class UniquePaths {
  private readonly entries = new Map<string, string | undefined>();
  add(key: string, file: string) {
    const duplicate = this.entries.has(key) && this.entries.get(key) !== file;
    this.entries.set(key, duplicate ? undefined : file);
  }

  /** An ambiguous key is present even though get cannot return a unique file. */
  has(key: string) {
    return this.entries.has(key);
  }

  get(key: string) {
    return this.entries.get(key);
  }
}

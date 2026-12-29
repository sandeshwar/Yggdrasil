import { posix as path } from 'node:path';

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

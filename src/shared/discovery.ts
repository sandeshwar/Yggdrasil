import ignore, { type Ignore } from 'ignore';

type Layer = { dir: string; matcher: Ignore; ignoreCase: boolean };

// Each directory inherits only the rules of ancestors that were entered.
// Names passed to descend include a trailing slash, paths to excludes do not.
export class DirectoryRules {
  constructor(private readonly layers: Layer[] = []) {}

  extend(dir: string, config: string, ignoreCase = false) {
    const matcher = ignore({ ignoreCase }).add(config);
    return new DirectoryRules([...this.layers, { dir, matcher, ignoreCase }]);
  }

  excludes(path: string) {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const { dir, matcher } = this.layers[i];
      const match = matcher.test(path.slice(dir.length));
      if (match.ignored || match.unignored) return match.ignored;
    }
    return false;
  }

  descend(directory: string): DirectoryRules | null {
    if (this.excludes(directory)) return null;
    // A nested negation may have restored a directory excluded by an outer
    // matcher. Otherwise that matcher would exclude the parent again on
    // every child lookup. Override just this depth in this subtree. Rules
    // matching children directly (including /**) must still apply.
    let next: Layer[] | undefined;
    for (const [i, layer] of this.layers.entries()) {
      const relative = directory.slice(layer.dir.length);
      if (!layer.matcher.ignores(relative)) continue;
      const depth = relative.split('/').length - 1;
      const matcher = ignore({ ignoreCase: layer.ignoreCase })
        .add(layer.matcher)
        .add('!' + '/*'.repeat(depth) + '/');
      next ??= this.layers.slice();
      next[i] = { ...layer, matcher };
    }
    return next ? new DirectoryRules(next) : this;
  }
}

class ExcludedContent extends Error {}
const decoder = new TextDecoder('utf-8', { fatal: true });

export function decodeSource(bytes: Uint8Array) {
  if (bytes.includes(0)) throw new ExcludedContent('Binary file.');
  try {
    return decoder.decode(bytes);
  } catch {
    throw new ExcludedContent('File is not UTF-8.');
  }
}

// Keep expected content exclusions silent. Permission, I/O and stamp
// failures make any policy decision over the remaining sources incomplete.
export function readFailure(path: string, error: unknown) {
  return error instanceof ExcludedContent ? undefined : 'Could not read source ' + path;
}

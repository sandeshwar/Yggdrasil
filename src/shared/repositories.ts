import type { Investigation } from './investigate.js';

// Aliases are capabilities within the current desktop session. No absolute
// workspace paths or raw file contents are part of a search response.
export interface RepoInfo {
  alias: string;
  name: string;
  files: number;
  packageName?: string;
  /** Navigation hint, including source and legacy fallback candidates. */
  entry?: string;
  /** Indexed root the isolated ES module loader may use for a bare import. */
  verificationEntry?: string;
  reused?: number;
}

export function samePackageMappings(before: RepoInfo[], after: RepoInfo[]) {
  return (
    before.length === after.length &&
    before.every(({ alias, packageName, entry, verificationEntry }) => {
      const next = after.find((item) => item.alias === alias);
      return (
        next &&
        next.packageName === packageName &&
        next.entry === entry &&
        next.verificationEntry === verificationEntry
      );
    })
  );
}

export interface RepoLink {
  from: string;
  path: string;
  line: number;
  specifier: string;
  to: string;
  target?: string;
}

export interface RepoSearch {
  results: { repo: RepoInfo; data: Investigation }[];
  links: RepoLink[];
  partial: boolean;
}

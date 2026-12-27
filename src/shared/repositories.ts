import type { Investigation } from './investigate.js';

// Aliases are capabilities within the current desktop session. No absolute
// workspace paths or raw file contents are part of a search response.
export interface RepoInfo {
  alias: string;
  name: string;
  files: number;
  packageName?: string;
  entry?: string;
  reused?: number;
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

// The desktop bridge accepts GitHub identifiers only. Credentials never appear
// in responses and are deliberately separate from the cached review snapshot.
type Connection = { workspace: string; repository: string; token: string };
export type PullState = 'open' | 'closed' | 'all';
export type GitHubAction =
  | { kind: 'pulls'; page: number; state: PullState }
  | { kind: 'review'; number: number }
  | { kind: 'files'; number: number; base: string; head: string; page: number }
  | { kind: 'checks'; head: string; page: number }
  | { kind: 'annotations'; run: number; head: string; page: number };
export type GitHubRequest = Connection & GitHubAction;
export type GitHubPage<T> = { items: T[]; page: number; next: boolean; limited: boolean };
export type PullSummary = {
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  author: string;
  updated: string;
};
export type PullRequest = PullSummary & {
  base: string;
  head: string;
  baseRef: string;
  headRef: string;
  files: number;
  additions: number;
  deletions: number;
  body: string;
};
export type GitHubFile = {
  path: string;
  previous?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  clipped: boolean;
};
export type GitHubCheck = {
  run?: number;
  name: string;
  status: string;
  description: string;
  annotations: number;
  result: 'passed' | 'failed' | 'waiting' | 'neutral' | 'unknown';
};
export type GitHubAnnotation = {
  path: string;
  line: number;
  end: number;
  level: string;
  message: string;
  title: string;
};
export type GitHubCI = GitHubPage<GitHubCheck> & { warnings: string[] };
export type GitHubReviewData = {
  fileWarning?: string;
  pull: PullRequest;
  files: GitHubPage<GitHubFile>;
  ci: GitHubCI;
};
export type GitHubResult =
  | ({ kind: 'pulls' } & GitHubPage<PullSummary>)
  | ({ kind: 'review' } & GitHubReviewData)
  | ({ kind: 'files' } & GitHubPage<GitHubFile>)
  | ({ kind: 'checks' } & GitHubCI)
  | ({ kind: 'annotations' } & GitHubPage<GitHubAnnotation>);
export interface GitHubBridge {
  request(request: GitHubRequest): Promise<GitHubResult>;
  cancel(): void;
}
export function validRepository(repository: unknown): repository is string {
  if (typeof repository !== 'string' || repository.length > 140) return false;
  const parts = repository.split('/');
  return (
    parts.length === 2 &&
    /^[a-z\d][a-z\d_-]{0,38}$/i.test(parts[0]) &&
    /^[a-z\d_.-]{1,100}$/i.test(parts[1]) &&
    !['.', '..'].includes(parts[1])
  );
}
export function validGitHubPath(path: string) {
  return (
    path.length <= 4096 &&
    !/[\x00-\x1f\x7f-\x9f\\:\u2028-\u202e\u2066-\u2069]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

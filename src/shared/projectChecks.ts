export const suites = {
  node: 'node --test',
  npm: 'npm test',
  run: 'npm run test:run',
  check: 'npm run check',
};
export type Suite = keyof typeof suites;
export type ProjectRun = { status: 'passed' | 'failed'; code: number; output: string; truncated: boolean };
export type ProjectChecks = {
  image: string;
  suite: Suite;
  count: number;
  /** Indexed entries omitted from the snapshot. Each pruned folder counts once. */
  excluded: number;
  before: ProjectRun;
  after: ProjectRun;
};

export function projectExclusions(count: number) {
  return 'Excluded indexed files or folders: ' + count + '. Tests or dependencies may be missing.';
}

// Preflight errors reject. A decline returns null. Once approved, an
// interrupted run must reach the renderer even when there are no exit codes.
export type ProjectCheckResult = ProjectChecks | { interrupted: string } | null;

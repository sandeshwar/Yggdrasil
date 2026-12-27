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
  before: ProjectRun;
  after: ProjectRun;
};

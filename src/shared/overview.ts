export type OverviewQuery = { type: 'overview'; limit: 10 | 30 | 75 };
export type FocusFile = {
  path: string;
  commits: number;
  churn: number;
  dependents: number;
  tests: string[];
  owners: string[];
  reason: 'edited' | 'importer' | 'history' | 'hub';
};
export interface Overview {
  head?: string;
  commits: {
    hash: string;
    parent: string;
    subject: string;
    author: string;
    date: string;
    files: number;
    added: number;
    removed: number;
  }[];
  files: FocusFile[];
  changed: number;
  tests: number;
  partial: boolean;
  ownership?: string;
  ownershipPartial: boolean;
  historyError?: string;
}
export const byAttention = (a: FocusFile, b: FocusFile) =>
  Number(b.reason === 'edited') - Number(a.reason === 'edited') ||
  Number(b.reason === 'importer') - Number(a.reason === 'importer') ||
  b.commits - a.commits ||
  b.dependents - a.dependents ||
  b.churn - a.churn ||
  a.path.localeCompare(b.path);

import { validGitHubPath } from './github.js';
import { validReviewPath } from './review.js';

export type ReviewProofQuery = { type: 'reviewProof'; head: string } & (
  { kind: 'architecture'; mergeBase: string; dir?: string } | { kind: 'checkout'; path: string; line: number }
);

export interface RevisionStats {
  files: number;
  analyzed: number;
  links: number;
  unresolved: number;
  affected: number;
  tests: number;
}

export type RevisionLink = {
  source: string;
  target: string;
  line: number;
  typeOnly: boolean;
};

export interface ImpactSite {
  path: string;
  test: boolean;
  before?: { via: string; depth: number; line: number; origin: string };
  after?: { via: string; depth: number; line: number; origin: string };
}

export interface ArchitectureProof {
  kind: 'architecture';
  mergeBase: string;
  head: string;
  dir?: string;
  before: RevisionStats;
  after: RevisionStats;
  added: number;
  removed: number;
  changes: (RevisionLink & { change: 'added' | 'removed' })[];
  impact: ImpactSite[];
  partial: boolean;
}

export type CheckoutProof = { kind: 'checkout'; head: string } & (
  { match: true; path: string } | { match: false; reason: string }
);

export type ReviewProofResult = ArchitectureProof | CheckoutProof;
export const fullRevision = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

export function isReviewProofQuery(input: unknown): input is ReviewProofQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as ReviewProofQuery;
  if (q.type !== 'reviewProof' || !fullRevision(q.head)) return false;
  if (q.kind === 'architecture')
    return (
      fullRevision(q.mergeBase) &&
      q.mergeBase.length === q.head.length &&
      (q.dir === undefined || validReviewPath(q.dir))
    );
  return (
    q.kind === 'checkout' &&
    validReviewPath(q.path) &&
    validGitHubPath(q.path) &&
    Number.isSafeInteger(q.line) &&
    q.line > 0 &&
    q.line <= 2000000
  );
}

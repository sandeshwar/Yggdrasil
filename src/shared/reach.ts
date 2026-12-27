// Only package names and paths from local indexes participate in traversal.
export type ReachQuery = { type: 'reach'; entry?: string; seed: { path: string } | { name: string } };
export type ImportSite = { path: string; line: number; via: string; depth: number };
export type ReachResult = { sites: ImportSite[]; partial: boolean; entryReached: boolean };
export type LinkedImpact = {
  kind: 'impact';
  groups: { repo: string; sites: (ImportSite & { provider: string; test: boolean })[] }[];
  notes: string[];
  partial: boolean;
};
export function validPackage(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= 214 &&
    /^(?:@[a-zA-Z0-9][\w.-]*\/)?[a-zA-Z0-9][\w.-]*$/.test(name)
  );
}

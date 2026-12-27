import { isBuiltin } from 'node:module';
import type { LinkedImpact, ReachQuery, ReachResult } from '../../shared/reach.js';
import { looksLikeTest } from '../../shared/reports/index.js';
import type { RepoInfo } from '../../shared/repositories.js';

export async function linkedImpact(
  repos: RepoInfo[],
  alias: string,
  path: string,
  query: (repo: string, input: ReachQuery) => Promise<ReachResult>,
): Promise<LinkedImpact> {
  const origin = repos.find((r) => r.alias === alias);
  if (!origin) throw new Error('Choose a linked repository.');
  const report: LinkedImpact = { kind: 'impact', groups: [], notes: [], partial: false };
  const queue: RepoInfo[] = [];
  const reached = new Set<string>();
  const groups = new Map<string, LinkedImpact['groups'][number]['sites']>();
  function append(repo: RepoInfo, provider: string, result: ReachResult) {
    if (result.partial) report.partial = true;
    const rows = groups.get(repo.alias) ?? [];
    const known = new Set(rows.map((row) => row.path));
    for (const site of result.sites) {
      if (known.has(site.path)) continue;
      if (rows.length >= 256) {
        report.partial = true;
        break;
      }
      rows.push({ ...site, provider, test: looksLikeTest(site.path) });
    }
    if (rows.length) groups.set(repo.alias, rows);
    if (!result.entryReached || reached.has(repo.alias)) return;
    reached.add(repo.alias);
    if (!repo.packageName || isBuiltin(repo.packageName)) return;
    if (repos.filter((r) => r.packageName === repo.packageName).length > 1) {
      report.notes.push(
        'Multiple checkouts declare ' + repo.packageName + '. Skipped this package boundary.',
      );
      return;
    }
    queue.push(repo);
  }
  const local = await query(alias, { type: 'reach', seed: { path }, entry: origin.entry });
  append(origin, alias, local);
  if (!origin.packageName || !origin.entry)
    report.notes.push('No indexed root package and entry point for this checkout. Showing local dependents.');
  else if (!local.entryReached)
    report.notes.push('No path found to the package entry point ' + origin.entry + '.');
  for (const provider of queue) {
    const targets = repos.filter((r) => r !== provider);
    const sets = await Promise.all(
      targets.map((repo) =>
        query(repo.alias, { type: 'reach', seed: { name: provider.packageName! }, entry: repo.entry }),
      ),
    );
    for (const [i, repo] of targets.entries()) {
      const result = sets[i];
      if (repo === origin) result.sites = result.sites.filter((s) => s.path !== path);
      append(repo, provider.alias, result);
    }
  }
  for (const [repo, sites] of groups) report.groups.push({ repo, sites });
  return report;
}

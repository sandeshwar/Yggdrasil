import type { Detail, Impact, Workspace } from '../platform.js';
import { looksLikeTest, report } from './index.js';

export function review(workspace: Workspace, detail: Detail, data: Impact, excludeTypes: boolean) {
  const direct = new Set(data.affected.filter((item) => item.depth === 1).map((item) => item.path));
  const tests = new Set(data.affected.filter((item) => looksLikeTest(item.path)).map((item) => item.path));
  const findings = report(
    excludeTypes
      ? {
          ...detail,
          imports: detail.imports.filter((item) => !item.typeOnly),
          dependents: detail.dependents.filter((item) => direct.has(item.path)),
        }
      : detail,
    data,
  );
  // Separate sibling packages even when the affected files share a source root.
  const dirs = data.affected.map(({ path }) => path.split('/').slice(0, -1));
  let shared = 0;
  while (dirs[0]?.[shared] && dirs.every((parts) => parts[shared] === dirs[0][shared])) shared++;
  // Drill one level deeper for broad roots such as packages/ and src/.
  const roots = new Set(dirs.map((parts) => parts[shared]));
  const depth = shared + (roots.size <= 3 ? 2 : 1);
  const counts = new Map<string, number>();
  for (const parts of dirs) {
    const folder = parts.slice(0, depth).join('/') || '.';
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const areas = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 5);
  const { summary } = workspace;
  const total = data.affected.length;
  const stamp = new Date(summary.updated).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const scope = [
    'Indexed ' + stamp + ' · ' + summary.files + ' files',
    ...(summary.skipped ? [summary.skipped + ' skipped'] : []),
    ...(summary.warnings?.length ? [summary.warnings.length + ' warnings'] : []),
  ].join(' · ');
  const guidance = total
    ? 'Start with the direct links. Ask maintainers to check what changed and confirm which tests cover it.'
    : 'Check for generated code and other projects that may use this file.';
  const caveat =
    'This review uses imports found in the indexed code. It cannot predict failures or confirm test coverage.';
  const brief = [
    'Change review · ' + workspace.name,
    detail.path,
    scope,
    '',
    ...(data.truncated
      ? ['Partial results. The search reached a limit and may miss additional files or cycles.']
      : []),
    total
      ? 'Files to review · ' + total + ' (' + direct.size + ' direct, ' + (total - direct.size) + ' indirect)'
      : 'No files linked to this file were found in the search.',
    ...(total
      ? [
          'Direct links use this file. Indirect links go through other files.',
          'Possible tests · ' + tests.size + ' of the ' + total + ' files match test naming conventions.',
        ]
      : []),
    ...(areas.length
      ? [
          '',
          'Largest groups by folder',
          ...areas.map(([folder, count]) => (folder === '.' ? 'Root files' : folder + '/') + ' · ' + count),
        ]
      : []),
    '',
    guidance,
    caveat,
    ...(excludeTypes ? ['Explicit type-only imports and exports were excluded.'] : []),
  ].join('\n');
  return { brief, findings, direct: direct.size, tests, scope, guidance, caveat, areas };
}

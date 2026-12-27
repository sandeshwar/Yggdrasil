import { looksLikeTest } from './reports/index.js';

const schema = /(?:^|\/)(?:migrations?\/|(?:openapi|swagger|schema)\.|[^/]*\.(?:proto|graphql|prisma|sql)$)/i;
const manifest = /(?:^|\/)(?:package\.json|pyproject\.toml|go\.mod|cargo\.toml|pom\.xml|composer\.json)$/i;

// Keep the ordering explainable. Each row must carry the actual observation
// behind its position rather than a synthetic probability or severity score.
export function reviewReasons(file: {
  path: string;
  status: string;
  modeChanged?: boolean;
  directImporters?: number;
  additions: number;
  deletions: number;
}) {
  const items: string[] = [];
  if (file.status === 'D' || file.status === 'removed')
    items.push(looksLikeTest(file.path) ? 'Test file removed' : 'File removed');
  if (file.status === 'R' || file.status === 'renamed') items.push('Path changed');
  if (schema.test(file.path)) items.push('Schema or migration');
  if (manifest.test(file.path)) items.push('Package manifest');
  if (file.modeChanged) items.push('Permissions changed');
  if ((file.directImporters ?? 0) >= 3)
    items.push(
      (file.directImporters ?? 0).toString() + (file.directImporters === 25 ? '+' : '') + ' direct importers',
    );
  if (file.additions + file.deletions >= 200)
    items.push((file.additions + file.deletions).toLocaleString('en-US') + ' lines changed');
  return items;
}

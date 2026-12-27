import type { WorkspaceIndex } from '../core/index.js';
import { byAttention, type Overview, type OverviewQuery } from '../../shared/overview.js';
import { looksLikeTest } from '../../shared/reports/index.js';
import { timeline } from './timeline.js';
import { ownership } from './owners.js';

export function overview(index: WorkspaceIndex, root: string, limit: OverviewQuery['limit']): Overview {
  const data: Overview = {
    commits: [],
    files: [],
    partial: false,
    ownershipPartial: false,
    tests: 0,
    changed: 0,
  };
  const touched = new Map<string, { commits: number; churn: number }>();
  try {
    const history = timeline(root, { type: 'timeline', limit });
    data.head = history.head;
    data.partial = history.shallow || history.skipped > 0;
    for (const c of history.commits) {
      data.commits.push({
        hash: c.hash,
        parent: c.parent,
        subject: c.subject,
        author: c.author,
        date: c.date,
        files: c.files.length,
        added: c.additions,
        removed: c.deletions,
      });
      for (const f of c.files) {
        const item = touched.get(f.path) ?? { commits: 0, churn: 0 };
        item.commits++;
        item.churn += f.additions + f.deletions;
        touched.set(f.path, item);
      }
    }
    data.changed = touched.size;
    data.tests = [...touched.keys()].filter(looksLikeTest).length;
  } catch (error) {
    data.historyError = error instanceof Error ? error.message : 'History unavailable.';
  }
  let rules = ownership('');
  for (const name of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    if (!index.contains(name)) continue;
    try {
      rules = ownership(index.readSource(name));
      data.ownership = name;
    } catch {
      data.ownershipPartial = true;
    }
    break;
  }
  const delta = index.latestChanges;
  const edited = new Set([...(delta?.added ?? []), ...(delta?.modified ?? [])]);
  const importers = new Set(delta?.affected);
  const history = [...touched]
    .sort((a, b) => b[1].commits - a[1].commits || b[1].churn - a[1].churn)
    .map(([path]) => path);
  const paths = new Set([...edited, ...importers, ...history, ...index.popular()]);
  let pathsChecked = 0;
  for (const path of paths) {
    if (data.files.length >= 100 || ++pathsChecked > 500) {
      data.partial = true;
      break;
    }
    if (!index.contains(path)) continue;
    const { commits = 0, churn = 0 } = touched.get(path) ?? {};
    const inbound = index.neighbors(path, 'in', 501);
    if (inbound.length > 500) data.partial = true;
    data.files.push({
      path,
      commits,
      churn,
      owners: rules.owners(path),
      dependents: inbound.length,
      tests: inbound.filter(looksLikeTest).slice(0, 5),
      reason: edited.has(path) ? 'edited' : importers.has(path) ? 'importer' : commits ? 'history' : 'hub',
    });
  }
  data.ownershipPartial ||= rules.partial;
  data.files.sort(byAttention);
  return data;
}

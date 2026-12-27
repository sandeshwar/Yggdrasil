import type { SourceCheck, TraceSource } from '../../shared/telemetry.js';
import { sourceLines } from '../../shared/sourceLines.js';
import type { WorkspaceIndex } from '../core/index.js';
import { HASH, included, reader, resolve } from './gitReader.js';

// A recorded path never goes to Git. The caller selects an indexed workspace
// path first. The only externally supplied history selector is a full object ID.
export function checkTraceSource(root: string, index: WorkspaceIndex, location: TraceSource): SourceCheck {
  const { path, line, revision } = location;
  let head: string | undefined;
  const result = (outcome: SourceCheck['outcome']): SourceCheck => ({ kind: 'deployment', outcome, head });
  if (!HASH.test(revision) || !included(path) || !index.contains(path)) return result('missing');
  let recorded: string;
  try {
    const git = reader(root);
    // Strict equality rejects a tag object or a local ref named like the requested commit.
    if (resolve(git, revision, 'recorded') !== revision) return result('unavailable');
    head = resolve(git, 'HEAD', 'checkout');
    const row = git(['ls-tree', '-z', revision, '--', path], 'Cannot inspect the recorded tree.');
    const item = /^100(?:644|755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(row);
    if (!item || !HASH.test(item[1]) || item[2] !== path) return result('missing');
    recorded = git(['cat-file', 'blob', item[1]], 'Cannot read the recorded file.');
    if (resolve(git, 'HEAD', 'checkout') !== head) return result('stale');
  } catch {
    return result('unavailable');
  }
  if (line < 1 || line > sourceLines(recorded)(recorded.length)) return result('line');
  try {
    const local = index.readSource(path);
    return result(local.replace(/\r\n/g, '\n') === recorded.replace(/\r\n/g, '\n') ? 'match' : 'changed');
  } catch {
    return result('stale');
  }
}

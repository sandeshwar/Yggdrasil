import { structuredPatch } from 'diff';
import type { Comparison } from '../../shared/platform.js';

export function compare(previous: string, current: string): Comparison {
  // Source, navigation and coverage count bare CR as a line break too.
  const lines = (text: string) => text.replace(/\r\n?/g, '\n');
  const patch = structuredPatch(
    'revision',
    'workspace',
    lines(previous),
    lines(current),
    undefined,
    undefined,
    {
      context: 3,
      timeout: 1000,
      maxEditLength: 5000,
    },
  );
  if (!patch) throw new Error('Change too large for inline comparison.');
  let additions = 0,
    deletions = 0;
  const rows: Comparison['rows'] = [];
  let truncated = false;
  for (const hunk of patch.hunks) {
    let old = hunk.oldStart,
      next = hunk.newStart;
    if (rows.length < 1500)
      rows.push({
        type: 'gap',
        text: '@@ -' + old + ',' + hunk.oldLines + ' +' + next + ',' + hunk.newLines + ' @@',
      });
    for (const line of hunk.lines) {
      const type = line[0] === '+' ? 'add' : line[0] === '-' ? 'remove' : line[0] === ' ' ? 'context' : 'gap';
      if (type === 'add') additions++;
      if (type === 'remove') deletions++;
      if (rows.length >= 1500) {
        truncated = true;
        continue;
      }
      if (line.length > 4097) truncated = true;
      rows.push({
        type,
        text: line.slice(1, 4097),
        before: type === 'remove' || type === 'context' ? old++ : undefined,
        after: type === 'add' || type === 'context' ? next++ : undefined,
      });
    }
  }
  return { rows, additions, deletions, truncated };
}

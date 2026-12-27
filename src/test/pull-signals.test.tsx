import { render, screen, fireEvent } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { PullSignals, pullSignals } from '../renderer/github/PullSignals';
import type { GitHubAnnotation, GitHubReviewData } from '../shared/github';

function example(): GitHubReviewData {
  return {
    pull: {
      number: 2,
      title: 'Refactor',
      state: 'open',
      draft: false,
      author: 'test',
      updated: 'today',
      base: 'a',
      head: 'b',
      baseRef: 'main',
      headRef: 'topic',
      files: 2,
      additions: 1,
      deletions: 3,
      body: '',
    },
    files: {
      items: [
        {
          path: 'src/migrate.sql',
          additions: 0,
          deletions: 1,
          status: 'modified',
          clipped: true,
          patch: '-bad',
        },
        {
          path: 'src/orders.ts',
          additions: 1,
          deletions: 2,
          status: 'modified',
          clipped: false,
          patch:
            "@@ -1,2 +1 @@\n-export function save() {}\n-router.post('/orders',save)\n+export function next() {}",
        },
      ],
      page: 1,
      next: false,
      limited: false,
    },
    ci: {
      page: 2,
      next: false,
      limited: false,
      warnings: [],
      items: [{ name: 'Smoke', status: 'failure', description: '', annotations: 1, result: 'failed' }],
    },
  };
}

const notes: GitHubAnnotation[] = [
  { path: 'src/orders.ts', line: 3, end: 3, level: 'failure', message: 'error', title: 'test' },
];

it('ranks only observed PR evidence and navigates loaded pages without a bridge', () => {
  const data = example();
  const analysis = pullSignals(data, notes);
  expect(analysis).toMatchObject({ testGap: true, partial: false, failures: 1, missing: 1 });
  expect(analysis.priority[0]).toEqual({
    index: 1,
    path: 'src/orders.ts',
    reasons: ['CI failure annotation', 'Removed export line', 'Removed route line'],
  });
  const inspect = vi.fn(),
    showChecks = vi.fn();
  render(
    <PullSignals
      data={data}
      annotations={notes}
      inspect={inspect}
      showChecks={showChecks}
      displayPath={(value) => value}
    />,
  );
  fireEvent.click(screen.getByText(/Review signals/));
  expect(screen.getByText(/1 patch unavailable or clipped/)).toBeVisible();
  fireEvent.click(screen.getByText(/Removed export line/));
  expect(inspect).toHaveBeenCalledWith(1);
  fireEvent.click(screen.getByText(/Review signals/));
  fireEvent.click(screen.getByText(/Inspect 1 failing check on CI page 2/));
  expect(showChecks).toHaveBeenCalledOnce();
});

it('withholds the test gap signal on partial inventories and respects added and deleted tests', () => {
  const data = example();
  data.files.next = true;
  expect(pullSignals(data)).toMatchObject({ testGap: false, partial: true });
  data.files.next = false;
  data.files.items[0].path = 'tests/orders.spec.ts';
  expect(pullSignals(data)).toMatchObject({ testGap: false, partial: false });
  data.files.items[0].status = 'removed';
  expect(pullSignals(data).testGap).toBe(true);
  expect(pullSignals(data).priority.some((item) => item.reasons.includes('Test file removed'))).toBe(true);
  data.pull.files = 3;
  expect(pullSignals(data)).toMatchObject({ testGap: false, partial: true });
});

import { continueWorkspace } from '../renderer/session';
import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IndexRevision } from '../renderer/ui';
import { Review } from '../renderer/review/Review';
import { Timeline } from '../renderer/review/Timeline';
import type { Workspace } from '../shared/platform';
import type { ReviewQuery, ReviewResult } from '../shared/review';
import type { TimelineCommit } from '../shared/timeline';

afterEach(() => vi.unstubAllGlobals());

const hash = 'a'.repeat(40);
const parent = 'b'.repeat(40);
const fork = 'c'.repeat(40);
const workspace = (): Workspace => ({
  id: 'project',
  location: 'project',
  name: 'project',
  entry: 'app.ts',
  summary: {
    files: 1,
    edges: 0,
    symbols: 0,
    skipped: 0,
    languages: [],
    updated: 1,
  },
});
const report: ReviewResult = {
  head: hash,
  base: parent,
  mergeBase: fork,
  skipped: 0,
  truncated: false,
  refs: ['main'],
  files: ['src/app.ts', 'src/main.ts'].map((path) => ({
    path,
    status: 'M',
    binary: false,
    additions: 1,
    deletions: 0,
    indexed: true,
    modeChanged: false,
  })),
};
it('pins review patches, remembers progress and offers model and source actions only for matching files', async () => {
  const query = vi.fn(async (q: ReviewQuery): Promise<ReviewResult> =>
    q.path
      ? {
          ...report,
          patch: {
            path: q.path,
            additions: 1,
            deletions: 0,
            rows: [{ text: 'run()', type: 'add', after: 10 }],
            matchesWorkspace: q.path === 'src/app.ts',
            truncated: false,
            evidence: [],
            evidenceUnavailable: false,
            evidenceTruncated: false,
            tests: [],
            dependents: 0,
            dependentsTruncated: false,
          },
        }
      : report,
  );
  vi.stubGlobal('yggdrasil', { query });
  const props = { workspace: workspace(), go: vi.fn(), onAnalyze: vi.fn() };
  const tab = render(<Review {...props} />);
  fireEvent.click(await screen.findByText('app.ts'));
  fireEvent.click(await screen.findByText('Ask Auri'));
  expect(query).toHaveBeenLastCalledWith({ type: 'review', base: parent, head: hash, path: 'src/app.ts' });
  expect(props.onAnalyze).toHaveBeenCalledWith('src/app.ts', parent, hash);
  fireEvent.click(screen.getByText('Mark reviewed'));
  fireEvent.click(screen.getByTitle('Go to line 10'));
  expect(props.go).toHaveBeenCalledWith('src/app.ts', 'Source', 10);
  tab.unmount();
  render(<Review {...props} />);
  expect(await screen.findByText('1 reviewed')).toBeVisible();
  fireEvent.click(screen.getByText('Next unreviewed'));
  expect(await screen.findByText(/Snapshot only/)).toBeVisible();
  expect(screen.queryByText('Ask Auri')).toBeNull();
  expect(screen.queryByTitle('Go to line 10')).toBeNull();
});

it('retains review marks across reindexing only for an unchanged comparison', async () => {
  let snapshot = report;
  vi.stubGlobal('yggdrasil', { query: async () => snapshot });
  const initial = workspace(),
    next = workspace(),
    changed = workspace();
  continueWorkspace(initial, next);
  continueWorkspace(next, changed);
  const show = (project: Workspace, revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Review desktop workspace={project} go={vi.fn()} />
    </IndexRevision.Provider>
  );
  const view = render(show(initial, 1));
  fireEvent.click(await screen.findByText('app.ts'));
  fireEvent.click(await screen.findByText('Mark reviewed'));
  view.rerender(show(next, 2));
  expect(await screen.findByText('1 reviewed')).toBeVisible();
  expect(screen.getByText('Reviewed')).toBeVisible();
  snapshot = { ...report, head: 'd'.repeat(40) };
  view.rerender(show(changed, 3));
  expect(await screen.findByText('0 reviewed')).toBeVisible();
});

it('scrubs from oldest to newest and compares the selected revision against its first parent', async () => {
  const latest: TimelineCommit = {
    hash,
    parent,
    subject: 'Latest change',
    author: 'Editor',
    date: '2026-01-02T00:00:00Z',
    additions: 1,
    deletions: 0,
    files: [{ path: 'app.ts', additions: 1, deletions: 0, binary: false }],
  };
  const first = { ...latest, hash: parent, parent: fork, subject: 'First change' };
  vi.stubGlobal('yggdrasil', {
    query: async () => ({
      head: hash,
      commits: [latest, first],
      skipped: 0,
      truncated: false,
      shallow: true,
    }),
  });
  const compare = vi.fn();
  render(<Timeline workspace={workspace()} compare={compare} go={vi.fn()} />);
  expect(await screen.findByText('Latest change')).toBeVisible();
  expect(screen.getByText('Shallow checkout')).toBeVisible();
  fireEvent.click(screen.getByLabelText('Previous commit'));
  expect(screen.getByText('First change')).toBeVisible();
  fireEvent.click(screen.getByText('Compare revision'));
  expect(compare).toHaveBeenCalledWith(fork, parent);
  fireEvent.click(screen.getByText('Compare to latest shown'));
  expect(compare).toHaveBeenCalledWith(parent, hash);
});

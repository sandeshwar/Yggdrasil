import { continueWorkspace } from '../renderer/session';
import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IndexRevision } from '../renderer/ui';
import { Review } from '../renderer/review/Review';
import { History } from '../renderer/Insights';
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
it('distinguishes a partial scan without visible files from a clean comparison', async () => {
  vi.stubGlobal('yggdrasil', { query: async () => ({ ...report, files: [], truncated: true }) });
  render(<Review desktop workspace={workspace()} go={vi.fn()} />);
  expect(await screen.findByText('Partial scan')).toBeVisible();
  expect(screen.getByText(/Some files were left unchecked/)).toBeVisible();
  expect(screen.queryByText('No reviewable changes')).toBeNull();
});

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

it('shows the retry notice on the listed file revision and still opens its comparison', async () => {
  const entry = { hash, author: 'Editor', subject: 'One change', date: '2026-01-02', reducedWindow: true };
  const query = vi.fn(async (q: { type: string }) =>
    q.type === 'history' ? [entry] : { rows: [], additions: 0, deletions: 0 },
  );
  vi.stubGlobal('yggdrasil', { query });
  render(<History path="file.ts" go={vi.fn()} copy={vi.fn()} />);
  expect(await screen.findByText(/shorter history window/)).toBeVisible();
  fireEvent.click(screen.getByText('Compare'));
  expect(await screen.findByText('No changes from this revision')).toBeVisible();
  expect(query).toHaveBeenLastCalledWith({ type: 'compare', path: 'file.ts', revision: hash });
});

it('reports a reduced timeline even when no eligible changes were returned', async () => {
  vi.stubGlobal('yggdrasil', {
    query: async () => ({ head: hash, commits: [], reducedWindow: true, truncated: false, skipped: 1 }),
  });
  render(<Timeline workspace={workspace()} compare={vi.fn()} go={vi.fn()} />);
  expect(await screen.findByText(/shorter history window/)).toBeVisible();
  expect(screen.queryByText(/Only part of the history was checked/)).toBeNull();
});

it('warns when a shortened history contains no visible commits', async () => {
  vi.stubGlobal('yggdrasil', {
    query: async () => ({ head: hash, commits: [], truncated: true, shallow: false, skipped: 1 }),
  });
  render(<Timeline workspace={workspace()} compare={vi.fn()} go={vi.fn()} />);
  expect(await screen.findByText(/Only part of the history was checked/)).toBeVisible();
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
      reducedWindow: true,
      skipped: 0,
      truncated: false,
      shallow: true,
    }),
  });
  const compare = vi.fn();
  render(<Timeline workspace={workspace()} compare={compare} go={vi.fn()} />);
  expect(await screen.findByText('Latest change')).toBeVisible();
  expect(screen.getByText('Shallow checkout')).toBeVisible();
  expect(screen.getByText(/shorter history window/)).toBeVisible();
  expect(screen.queryByText('Earlier revisions available')).toBeNull();
  fireEvent.click(screen.getByLabelText('Previous commit'));
  expect(screen.getByText('First change')).toBeVisible();
  fireEvent.click(screen.getByText('Compare revision'));
  expect(compare).toHaveBeenCalledWith(fork, parent);
  fireEvent.click(screen.getByText('Compare to latest shown'));
  expect(compare).toHaveBeenCalledWith(parent, hash);
});

it('tracks the selected timeline hash across saves and new commits until it leaves the window', async () => {
  const commit = (hash: string, parent: string, subject: string): TimelineCommit => ({
    hash,
    parent,
    subject,
    author: 'Editor',
    date: '2026-01-02T00:00:00Z',
    files: [],
    additions: 1,
    deletions: 0,
  });
  const newer = 'd'.repeat(40);
  let commits = [commit(hash, parent, 'Latest'), commit(parent, fork, 'Selected')];
  vi.stubGlobal('yggdrasil', {
    query: async () => ({
      head: commits[0]?.hash ?? newer,
      commits,
      skipped: 0,
      truncated: false,
      shallow: false,
    }),
  });
  const compare = vi.fn();
  const session = workspace();
  const show = (revision: number, project = workspace()) => {
    continueWorkspace(session, project);
    return (
      <IndexRevision.Provider value={revision}>
        <Timeline workspace={project} compare={compare} go={vi.fn()} />
      </IndexRevision.Provider>
    );
  };
  const view = render(show(1));
  fireEvent.click(await screen.findByLabelText('Previous commit'));
  for (const revision of [2, 3]) {
    if (revision === 3) commits = [commit(newer, hash, 'New tip'), ...commits];
    view.rerender(show(revision));
    await screen.findByText('Selected');
    fireEvent.click(screen.getByText('Compare revision'));
    expect(compare).toHaveBeenLastCalledWith(fork, parent);
  }
  const restored = commits;
  commits = [];
  view.rerender(show(4));
  await screen.findByText('No comparable changes in this window');
  commits = restored;
  view.rerender(show(5));
  await screen.findByText('New tip');
  fireEvent.click(screen.getByText('Compare revision'));
  expect(compare).toHaveBeenLastCalledWith(hash, newer);
  fireEvent.click(screen.getByLabelText('Previous commit'));
  fireEvent.click(screen.getByLabelText('Previous commit'));
  commits = commits.slice(0, 2);
  view.rerender(show(6));
  await screen.findByText('New tip');
  fireEvent.click(screen.getByText('Compare revision'));
  expect(compare).toHaveBeenLastCalledWith(hash, newer);
  fireEvent.click(screen.getByLabelText('Previous commit'));
  view.unmount();
  render(<Timeline workspace={workspace()} compare={compare} go={vi.fn()} />);
  expect(await screen.findByText('New tip')).toBeVisible();
});

it('keeps the applied working range across navigation while a reload is pending', async () => {
  const project = workspace();
  const query = vi.fn(async () => new Promise<never>(() => {}));
  vi.stubGlobal('yggdrasil', { query });
  const show = () => <Review desktop workspace={project} go={vi.fn()} />;
  const view = render(show());
  fireEvent.click(screen.getByText('Unstaged'));
  fireEvent.change(screen.getByLabelText('Review folder'), { target: { value: 'src/' } });
  fireEvent.click(screen.getByText('Reload changes'));
  view.unmount();
  render(show());
  expect(screen.getByLabelText('Review folder')).toHaveValue('src');
  expect(screen.getByText('Unstaged')).toHaveAttribute('aria-pressed', 'true');
});

it('keeps the folder, path, type and next unreviewed set until the comparison changes', async () => {
  let snapshot: ReviewResult = {
    ...report,
    files: [
      { ...report.files[0], path: 'src/orders.ts' },
      { ...report.files[0], path: 'lib/orders.ts' },
      { ...report.files[0], path: 'src/orders.test.ts', status: 'A' },
      { ...report.files[0], path: 'src/payments.ts' },
    ],
  };
  vi.stubGlobal('yggdrasil', { query: async () => snapshot });
  const initial = workspace();
  function show(revision: number) {
    const project = workspace();
    continueWorkspace(initial, project);
    return (
      <IndexRevision.Provider value={revision}>
        <Review desktop workspace={project} go={vi.fn()} />
      </IndexRevision.Provider>
    );
  }
  const tab = render(show(1));
  fireEvent.click(await screen.findByTitle('src · 3 files'));
  fireEvent.change(screen.getByLabelText('Filter changed files'), { target: { value: 'orders' } });
  fireEvent.change(screen.getByLabelText('Change type'), { target: { value: 'M' } });
  fireEvent.click(screen.getByTitle('Modified · src/orders.ts'));
  fireEvent.click(screen.getByText('Mark reviewed'));
  expect(screen.getByText('Next unreviewed')).toBeDisabled();
  tab.rerender(show(2));
  await screen.findByText('1 reviewed');
  expect(screen.getByLabelText('Filter changed files')).toHaveValue('orders');
  expect(screen.getByLabelText('Change type')).toHaveValue('M');
  expect(screen.getByTitle('Remove folder filter')).toHaveTextContent('src');
  expect(screen.getByText('Next unreviewed')).toBeDisabled();
  expect(screen.queryByTitle('Modified · lib/orders.ts')).toBeNull();
  expect(screen.queryByTitle('Added · src/orders.test.ts')).toBeNull();
  expect(screen.queryByTitle('Modified · src/payments.ts')).toBeNull();
  snapshot = { ...snapshot, head: 'd'.repeat(40) };
  tab.rerender(show(3));
  await screen.findByText('0 reviewed');
  expect(screen.getByLabelText('Filter changed files')).toHaveValue('');
  expect(screen.getByLabelText('Change type')).toHaveValue('all');
  expect(screen.queryByTitle('Remove folder filter')).toBeNull();
  expect(screen.getByTitle('Modified · lib/orders.ts')).toBeVisible();
});

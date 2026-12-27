import { render, screen, fireEvent, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Review } from '../renderer/review/Review';
import type { Query, Workspace } from '../shared/platform';
import type { WorkingResult } from '../shared/working';

afterEach(() => vi.unstubAllGlobals());

const report: WorkingResult = {
  scope: 'staged',
  dir: '',
  snapshot: 'a'.repeat(64),
  conflicts: 1,
  truncated: false,
  skipped: 0,
  files: [
    {
      path: 'src/api.ts',
      status: 'M',
      directImporters: 7,
      additions: 2,
      deletions: 1,
      modeChanged: false,
      binary: false,
      indexed: true,
    },
  ],
};

function setup() {
  const query = vi.fn(async (q: Query) => {
    if (q.type === 'review')
      return {
        base: 'main',
        head: 'HEAD',
        mergeBase: 'main',
        refs: [],
        files: [],
        skipped: 0,
        truncated: false,
      };
    if (q.type !== 'working') throw new Error('Unexpected query');
    const matchesWorkspace = q.scope === 'unstaged';
    const response: WorkingResult = { ...report, dir: q.dir, scope: q.scope };
    if (q.path)
      response.patch = {
        path: q.path,
        additions: 2,
        deletions: 1,
        truncated: false,
        rows: [{ type: 'add', text: 'new handler', after: 7 }],
        matchesWorkspace,
        tests: ['src/api.test.ts'],
        evidence: [],
        evidenceTruncated: false,
        evidenceUnavailable: false,
        dependents: 7,
        dependentsTruncated: false,
        contracts: [
          { kind: 'Route', name: 'GET /before', change: 'removed', line: 2 },
          { kind: 'Route', name: 'POST /after', change: 'added', line: 7 },
        ],
      };
    return response;
  });
  vi.stubGlobal('yggdrasil', { query });
  const props = {
    desktop: true,
    workspace: { id: 'project' } as Workspace,
    go: vi.fn(),
    onInspect: vi.fn(),
    onAnalyze: vi.fn(),
  };
  render(<Review {...props} />);
  return { ...props, query };
}

it('ranks changed files by observed evidence and guards staged source links when the checkout differs', async () => {
  const { query, go } = setup();
  fireEvent.click(screen.getByText('Staged'));
  const hints = within(await screen.findByLabelText('Review priorities'));
  expect(hints.getByText(/No added or updated test files/)).toBeVisible();
  expect(screen.getByText(/conflicted path/)).toBeVisible();
  fireEvent.click(hints.getByText('7 direct importers'));
  await screen.findByText(/Snapshot only/);
  expect(query).toHaveBeenLastCalledWith({
    type: 'working',
    scope: 'staged',
    dir: '',
    path: 'src/api.ts',
    snapshot: report.snapshot,
  });
  expect(screen.queryByText('Ask Auri')).toBeNull();
  expect(screen.queryByTitle('Go to line 7')).toBeNull();
  expect(screen.getByText(/POST \/after/).closest('button')).toBeNull();
  fireEvent.click(screen.getByText('Workspace impact'));
  expect(go).toHaveBeenCalledWith('src/api.ts', 'Impact');
}, 15000);

it('limits the folder selector and sends only matching new locations to source and Auri', async () => {
  const { query, go, onInspect, onAnalyze } = setup();
  fireEvent.click(screen.getByText('Unstaged'));
  const input = screen.getByLabelText('Review folder');
  fireEvent.change(input, { target: { value: '../src' } });
  expect(screen.getByText('Reload changes')).toBeDisabled();
  fireEvent.change(input, { target: { value: 'src/' } });
  fireEvent.click(screen.getByText('Reload changes'));
  fireEvent.click(await screen.findByText('api.ts'));
  fireEvent.click(await screen.findByText(/POST \/after/));
  expect(query).toHaveBeenLastCalledWith({
    type: 'working',
    scope: 'unstaged',
    dir: 'src',
    path: 'src/api.ts',
    snapshot: report.snapshot,
  });
  expect(go).toHaveBeenCalledWith('src/api.ts', 'Source', 7);
  expect(screen.getByText(/GET \/before/).closest('button')).toBeNull();
  fireEvent.click(screen.getByText('Ask Auri'));
  expect(onInspect).toHaveBeenCalledWith('src/api.ts', 7);
  expect(onAnalyze).not.toHaveBeenCalled();
}, 15000);

it('keeps working copy controls out of the built-in demo', () => {
  vi.stubGlobal('yggdrasil', { query: vi.fn() });
  render(<Review desktop workspace={{ id: 'demo' } as Workspace} go={vi.fn()} />);
  expect(screen.queryByText('Staged')).toBeNull();
  expect(screen.getByText('Compare')).toBeVisible();
});

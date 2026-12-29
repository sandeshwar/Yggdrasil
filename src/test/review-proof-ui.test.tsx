import { continueWorkspace } from '../renderer/session';
import { IndexRevision } from '../renderer/ui';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { Review } from '../renderer/review/Review';
import { pinCoverage } from '../renderer/review/Coverage';
import type { Query, Workspace } from '../shared/platform';
import type { ReviewResult } from '../shared/review';
import type { ArchitectureProof } from '../shared/reviewProof';
const head = 'a'.repeat(40),
  base = 'b'.repeat(40),
  mergeBase = 'c'.repeat(40);
const report: ReviewResult = {
  head,
  base,
  mergeBase,
  refs: [],
  skipped: 0,
  truncated: false,
  files: ['cart.ts', 'index.ts'].map((path) => ({
    path,
    status: 'M',
    additions: 3,
    deletions: 0,
    binary: false,
    indexed: true,
    modeChanged: false,
  })),
};
const patch: NonNullable<ReviewResult['patch']> = {
  path: 'cart.ts',
  matchesWorkspace: false,
  additions: 3,
  deletions: 0,
  evidence: [],
  evidenceTruncated: false,
  evidenceUnavailable: false,
  dependents: 0,
  dependentsTruncated: false,
  tests: [],
  truncated: false,
  rows: [
    { type: 'context', before: 1, after: 1, text: 'class Cart {' },
    { type: 'add', after: 2, text: '  get(){' },
    { type: 'add', after: 3, text: '    return 3;' },
    { type: 'add', after: 4, text: '  }' },
  ],
};
const stats = { files: 5, analyzed: 4, links: 3, unresolved: 1, affected: 1, tests: 1 };
const proof: ArchitectureProof = {
  kind: 'architecture',
  head,
  mergeBase,
  before: stats,
  after: { ...stats, links: 4 },
  added: 1,
  removed: 0,
  partial: true,
  changes: [{ source: 'cart.ts', line: 3, target: 'pricing.ts', typeOnly: true, change: 'added' }],
  impact: [
    { path: 'unit.test.ts', test: true, after: { via: 'use.ts', depth: 2, origin: 'cart.ts', line: 8 } },
  ],
};
const xml = (commit?: string) =>
  '<coverage' +
  (commit !== undefined ? ' commit="' + commit + '"' : '') +
  '><packages><package><classes><class filename="cart.ts"><lines>' +
  '<line number="1" hits="0"/><line number="2" hits="1"/><line number="3" hits="0"/>' +
  '</lines></class></classes></package></packages></coverage>';
function setup() {
  const query = vi.fn(async (q: Query) =>
    q.type === 'reviewProof' ? proof : q.type === 'review' && q.path ? { ...report, patch } : report,
  );
  vi.stubGlobal('yggdrasil', { query });
  const go = vi.fn();
  render(<Review workspace={{ id: 'project' } as Workspace} go={go} desktop />);
  return { query, go };
}
afterEach(() => vi.unstubAllGlobals());
it('keeps architecture opt-in, uses the merge base and links affected tests to the committed patch', async () => {
  const { query } = setup();
  const compare = await screen.findByText('Compare architecture');
  expect(query).toHaveBeenCalledTimes(1);
  fireEvent.click(compare);
  expect(await screen.findByText(/Partial comparison/)).toBeVisible();
  expect(query).toHaveBeenLastCalledWith({ type: 'reviewProof', kind: 'architecture', mergeBase, head });
  expect(screen.getByText(/pricing.ts/)).toBeInTheDocument();
  fireEvent.click(screen.getByText(/Unchanged files that depend/));
  const graph = within(screen.getByLabelText('Architecture comparison'));
  fireEvent.click(graph.getByLabelText('Likely tests only'));
  expect(graph.getByText(/unit.test.ts/)).toBeVisible();
  fireEvent.click(graph.getByText('cart.ts', { selector: 'button' }));
  expect(await screen.findByText(/Snapshot only/)).toBeVisible();
  expect(query).toHaveBeenLastCalledWith({ type: 'review', path: 'cart.ts', base, head });
});
it('keeps literal spaces when comparing architecture in sibling folders', async () => {
  const { query } = setup();
  const input = await screen.findByLabelText('Architecture scope');
  for (const dir of ['src', ' src', 'src ', ' ']) {
    fireEvent.change(input, { target: { value: dir } });
    query.mockResolvedValueOnce({ ...proof, dir });
    fireEvent.click(screen.getByText('Compare architecture'));
    await waitFor(() =>
      expect(query).toHaveBeenLastCalledWith({
        type: 'reviewProof',
        kind: 'architecture',
        mergeBase,
        head,
        dir,
      }),
    );
    expect(await screen.findByText(/Partial comparison/)).toBeVisible();
  }
});
it('rejects missing, conflicting or shortened provenance and distinguishes manual input', () => {
  expect(pinCoverage(report, xml(head), '')).toMatchObject({ origin: 'report', commit: head });
  expect(pinCoverage(report, xml(), head)).toMatchObject({ origin: 'manual', commit: head });
  for (const [value, manual] of [
    [xml(), ''],
    [xml(base), head],
    [xml(head), base],
    [xml(head.slice(0, 7)), ''],
    [xml(''), head],
  ]) {
    expect(() => pinCoverage(report, value, manual)).toThrow(/commit/);
  }
  expect(() => pinCoverage(report, '<!DOCTYPE coverage>' + xml(head), '')).toThrow(/DTD/);
});
it('shows zero-hit additions separately from unreported lines, focuses snapshot rows and clears coverage on recompare', async () => {
  const { go } = setup();
  fireEvent.click(await screen.findByText('Check test coverage'));
  const upload = (body: string) =>
    fireEvent.change(screen.getByLabelText('Review coverage XML'), {
      target: { files: [{ size: body.length, text: async () => body }] },
    });
  upload(xml(base));
  expect(await screen.findByRole('alert')).toHaveTextContent('does not match');
  upload(xml(head));
  expect(await screen.findByRole('status')).toHaveTextContent('Report commit matches');
  expect(screen.getByText('No report')).toBeVisible();
  fireEvent.click(screen.getByText('2 missed'));
  expect(await screen.findByText('1 hit · 1 missed · 1 unreported')).toBeVisible();
  fireEvent.click(screen.getByLabelText('Jump to missed line 3'));
  expect(document.activeElement).toHaveAttribute('data-gap', '3');
  expect(go).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Overview'));
  expect(screen.getByText(/Coverage gaps/)).toBeVisible();
  fireEvent.click(screen.getByText('Compare'));
  await waitFor(() => expect(screen.getByText('Check test coverage')).toBeVisible());
  expect(screen.queryByText('2 missed')).toBeNull();
});

it.each(['new head', 'recompare', 'new session'])(
  'retains pinned coverage with review marks on unrelated saves, clearing both on %s',
  async (reset) => {
    const session = { id: 'project' } as Workspace;
    let current = report;
    vi.stubGlobal('yggdrasil', {
      query: async (q: Query) => (q.type === 'review' && q.path ? { ...current, patch } : current),
    });
    const show = (value: number, same = true) => {
      const workspace = { ...session };
      if (same) continueWorkspace(session, workspace);
      return (
        <IndexRevision.Provider value={value}>
          <Review desktop workspace={workspace} go={vi.fn()} />
        </IndexRevision.Provider>
      );
    };
    const view = render(show(1));
    fireEvent.click(await screen.findByText('Check test coverage'));
    const body = xml(head);
    fireEvent.change(screen.getByLabelText('Review coverage XML'), {
      target: { files: [{ size: body.length, text: async () => body }] },
    });
    fireEvent.click(await screen.findByText('2 missed'));
    const label = '1 hit · 1 missed · 1 unreported';
    await screen.findByText(label);
    fireEvent.click(screen.getByText('Mark reviewed'));
    view.rerender(show(2));
    expect(await screen.findByText(label)).toBeVisible();
    expect(screen.getByText('1 reviewed')).toBeVisible();
    if (reset === 'new head') {
      current = { ...report, head: 'd'.repeat(40) };
      view.rerender(show(3));
    } else if (reset === 'recompare') fireEvent.click(screen.getByText('Compare'));
    else {
      view.unmount();
      render(show(3, false));
    }
    expect(await screen.findByText('0 reviewed')).toBeVisible();
    expect(screen.getByText('Check test coverage')).toBeVisible();
    expect(screen.queryByText('2 missed')).toBeNull();
  },
);

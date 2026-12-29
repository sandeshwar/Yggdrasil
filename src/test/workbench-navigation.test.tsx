import { File as NodeFile } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Workbench, type Snapshot } from '../renderer/Workbench';
import { MemoryIndex } from '../renderer/browser/memory';
import { continueWorkspace } from '../renderer/session';
import * as ui from '../renderer/ui';
import type { Graph, Query, Workspace } from '../shared/platform';
import type { ReviewResult } from '../shared/review';
import type { GitHubResult } from '../shared/github';

vi.mock('../renderer/Source', () => ({ default: () => <div>Source editor</div> }));
vi.mock('../renderer/map/DependencyMap', () => ({
  default: ({ graph }: { graph: Graph }) => <output data-testid="map">{JSON.stringify(graph)}</output>,
}));

const methods = [
  [HTMLElement.prototype, 'scrollIntoView'],
  [HTMLDialogElement.prototype, 'showModal'],
  [HTMLDialogElement.prototype, 'close'],
] as const;
const originals = methods.map(([proto, key]) => Object.getOwnPropertyDescriptor(proto, key));
beforeEach(() => {
  vi.stubGlobal('innerWidth', 680);
  for (const [proto, key] of methods)
    Object.defineProperty(proto, key, { value: vi.fn(), configurable: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  methods.forEach(([proto, key], i) => {
    if (originals[i]) Object.defineProperty(proto, key, originals[i]!);
    else Reflect.deleteProperty(proto, key);
  });
});

const path = 'src/orders.ts';
const destination = 'src/cart.ts';
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const page = { page: 1, items: [], limited: false, next: false };
const pull: GitHubResult = {
  kind: 'review',
  pull: {
    number: 1,
    title: 'Checkout',
    state: 'open',
    draft: false,
    author: 'dev',
    updated: 'today',
    base,
    head,
    baseRef: 'main',
    headRef: 'checkout',
    files: 0,
    additions: 0,
    deletions: 0,
    body: '',
  },
  files: page,
  ci: { ...page, warnings: [] },
};
const patch: ReviewResult['patch'] = {
  path,
  additions: 1,
  deletions: 0,
  rows: [{ type: 'add', text: 'checkout()', after: 2 }],
  matchesWorkspace: true,
  truncated: false,
  evidence: [],
  evidenceUnavailable: false,
  evidenceTruncated: false,
  tests: [],
  dependents: 0,
  dependentsTruncated: false,
};
function git(q: Extract<Query, { type: 'review' | 'working' | 'timeline' }>) {
  if (q.type === 'timeline')
    return {
      head,
      commits: [
        {
          hash: head,
          parent: base,
          author: 'dev',
          subject: 'Checkout',
          date: '2026-01-02',
          files: [],
          additions: 1,
          deletions: 0,
        },
      ],
      skipped: 0,
      truncated: false,
      shallow: false,
    };
  const report = {
    files: [
      { path, status: 'M', additions: 1, deletions: 0, binary: false, indexed: true, modeChanged: false },
    ],
    skipped: 0,
    truncated: false,
    patch: q.path ? patch : undefined,
  };
  if (q.type === 'working')
    return { ...report, scope: q.scope, dir: q.dir, conflicts: 0, snapshot: 'f'.repeat(64) };
  const replacement = q.base === 'release' || q.base === 'c'.repeat(40);
  const resolved = replacement ? 'c'.repeat(40) : base;
  return {
    ...report,
    refs: [],
    base: resolved,
    mergeBase: resolved,
    head: replacement ? 'd'.repeat(40) : head,
  };
}
async function build(removed: boolean) {
  const files = new Map<string, File>();
  const source = removed
    ? 'export function checkout() {}'
    : "import {cart} from './cart';\nexport function checkout() { cart(); }";
  files.set(path, new NodeFile([source], path) as unknown as File);
  if (!removed)
    files.set(destination, new NodeFile(['export function cart() {}'], destination) as unknown as File);
  return MemoryIndex.build({ name: 'orders', skipped: 0, files });
}

async function open(view: 'Review' | 'Impact' | 'Flow') {
  let index = await build(false);
  const workspace: Workspace = {
    id: 'orders',
    name: 'orders',
    location: 'repo',
    entry: path,
    summary: { ...index.summary(), updated: 1 },
  };
  const query = vi.fn(async (q: Query) =>
    q.type === 'review' || q.type === 'working' || q.type === 'timeline' ? git(q) : index.execute(q),
  );
  vi.stubGlobal('yggdrasil', { query, github: { request: async () => pull, cancel: vi.fn() } });
  const start: Snapshot = {
    mode: '2d',
    current: { path, line: view === 'Flow' ? 2 : 1, view, root: path, depth: 1 },
  };
  const show = (project: Workspace) => (
    <ui.IndexRevision.Provider value={project.summary.updated}>
      <Workbench
        desktop
        workspace={project}
        start={start}
        selected={{}}
        choose={vi.fn()}
        pick={vi.fn()}
        refresh={vi.fn()}
        blocked={false}
      />
    </ui.IndexRevision.Provider>
  );
  const tab = render(show(workspace));
  let previous = workspace;
  function publish(changes?: Workspace['changes'], warnings?: string[]) {
    const next = {
      ...workspace,
      summary: { ...index.summary(), updated: previous.summary.updated + 1, warnings },
      changes,
    };
    continueWorkspace(previous, next);
    tab.rerender(show(next));
    previous = next;
  }
  async function removeDestination(delta = 'complete') {
    index = await build(true);
    publish(
      delta === 'missing'
        ? undefined
        : {
            added: [],
            removed: delta === 'complete' ? [destination] : [],
            modified: [path],
            total: 2,
          },
    );
  }
  return { query, removeDestination, publish };
}
const back = () => fireEvent.click(screen.getByTitle('Back (Alt+Left)'));
async function click(label: string) {
  fireEvent.click(await screen.findByText(label, { selector: 'button' }, { timeout: 10000 }));
}

it.each([
  ['Timeline', 'Staged'],
  ['GitHub', 'Unstaged'],
  ['GitHub', 'Commits'],
])('restores the applied comparison after %s → %s → Source → Back', async (from, mode) => {
  const { query } = await open('Review');
  await click(from);
  if (from === 'Timeline') {
    await click('Compare revision');
  } else {
    fireEvent.change(await screen.findByLabelText('GitHub repository', {}, { timeout: 10000 }), {
      target: { value: 'org/orders' },
    });
    fireEvent.change(screen.getByLabelText('Pull request number'), { target: { value: '1' } });
    await click('Open PR');
    await click('Compare local commits');
  }
  await screen.findByTitle('Modified · ' + path);
  expect(screen.getByLabelText('Base')).toHaveValue(base);
  expect(screen.getByLabelText('Head')).toHaveValue(head);
  const commits = mode === 'Commits';
  if (commits) {
    fireEvent.change(screen.getByLabelText('Base'), { target: { value: 'release' } });
    fireEvent.change(screen.getByLabelText('Head'), { target: { value: 'fix' } });
    await click('Compare');
  } else {
    await click(mode);
    fireEvent.change(screen.getByLabelText('Review folder'), { target: { value: 'src' } });
    await click('Reload changes');
  }
  fireEvent.click(await screen.findByTitle('Modified · ' + path));
  await click('Mark reviewed');
  fireEvent.click(await screen.findByTitle('Go to line 2'));
  await screen.findByText('Source editor');
  query.mockClear();
  back();
  expect(await screen.findByText('1 reviewed')).toBeVisible();
  expect(screen.getByText(mode, { selector: 'button' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByTitle('Modified · ' + path)).toHaveAttribute('aria-pressed', 'true');
  expect(await screen.findByTitle('Go to line 2')).toBeVisible();
  expect(query).toHaveBeenCalledWith(
    commits
      ? { type: 'review', base: 'release', head: 'fix' }
      : { type: 'working', scope: mode.toLowerCase(), dir: 'src' },
  );
  expect(query).not.toHaveBeenCalledWith({ type: 'review', base, head });
});

it.each(['Back', 'Forward'])(
  'refreshes the displayed and exported import path when using %s',
  async (direction) => {
    const { query, removeDestination } = await open('Impact');
    const download = vi.spyOn(ui, 'download').mockImplementation(() => {});
    await click('Choose destination');
    fireEvent.change(screen.getByLabelText('Search files'), { target: { value: 'cart.ts' } });
    fireEvent.click(await screen.findByText('cart.ts', { selector: '.hits b' }));
    await click('Show path on map');
    const graph = async (): Promise<Graph> => JSON.parse((await screen.findByTestId('map')).textContent!);
    expect((await graph()).edges).toContainEqual(expect.objectContaining({ from: path, to: destination }));
    if (direction === 'Back') {
      await click('Source');
      await screen.findByText('Source editor');
    } else {
      back();
      await screen.findByLabelText('Impact view');
    }
    query.mockClear();
    await removeDestination();
    if (direction === 'Back') back();
    else fireEvent.click(screen.getByTitle('Forward (Alt+Right)'));
    const current = await graph();
    expect(current.nodes.map((n) => n.path)).toEqual([path]);
    expect(current.edges).toEqual([]);
    expect(query).toHaveBeenCalledWith({ type: 'graph', path, depth: 1 });
    fireEvent.click(screen.getByTitle('Export graph'));
    await click('JSON');
    expect(JSON.parse(download.mock.calls[0][1])).toEqual(current);
  },
);

it.each(['missing', 'truncated', 'complete'])(
  'keeps a valid Flow selection and recovers a deleted file with a %s delta',
  async (delta) => {
    const { query, publish, removeDestination } = await open('Flow');
    fireEvent.click(await screen.findByTitle('Focus on cart', {}, { timeout: 10000 }));
    await screen.findByDisplayValue('cart · L1');
    query.mockClear();
    publish(undefined, ['Scan coverage changed']);
    await screen.findByDisplayValue('cart · L1');
    expect(query).toHaveBeenCalledWith({ type: 'detail', path: destination });
    expect(query).not.toHaveBeenCalledWith({ type: 'detail', path });
    await removeDestination(delta);
    expect(await screen.findByTitle('Open ' + path)).toBeVisible();
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ type: 'knowledge', path, line: 1 }));
  },
);

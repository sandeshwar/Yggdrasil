import { useDomMethods } from './domMethods';
import { File as NodeFile } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { readFileSync } from 'node:fs';
import { parseOTLP } from '../shared/otlp';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Workbench, type Snapshot } from '../renderer/Workbench';
import { MemoryIndex } from '../renderer/browser/memory';
import { continueWorkspace } from '../renderer/session';
import * as ui from '../renderer/ui';
import type { Graph, Query, Workspace } from '../shared/platform';
import type { ReviewResult } from '../shared/review';
import type { GitHubResult } from '../shared/github';

vi.mock('../renderer/map/DependencyMap', () => ({
  default: ({ graph, onSelect }: { graph: Graph; onSelect: (node: string) => void }) => (
    <>
      <output data-testid="map">{JSON.stringify(graph)}</output>
      {graph.nodes.map((node) => (
        <button key={node.path} onClick={() => onSelect(node.path)}>
          Select {node.path}
        </button>
      ))}
    </>
  ),
}));

useDomMethods();
useDomMethods([
  [Range.prototype, 'getClientRects', () => []],
  [Range.prototype, 'getBoundingClientRect', () => new DOMRect()],
]);
beforeEach(() => {
  vi.stubGlobal('innerWidth', 680);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    files: 1,
    additions: 1,
    deletions: 1,
    body: '',
  },
  files: {
    ...page,
    items: [
      {
        path,
        status: 'modified',
        clipped: false,
        additions: 1,
        deletions: 1,
        patch: '@@ -1 +1 @@\n-old\n+new',
      },
    ],
  },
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

async function open(view: 'Source' | 'Review' | 'Impact' | 'Flow' | 'Map', line = view === 'Flow' ? 2 : 1) {
  let index = await build(false);
  const workspace: Workspace = {
    id: 'orders',
    name: 'orders',
    location: 'repo',
    entry: path,
    summary: { ...index.summary(), updated: 1 },
  };
  const query = vi.fn(async (q: Query) =>
    q.type === 'reviewProof'
      ? { kind: 'checkout', head, match: true, path }
      : q.type === 'review' || q.type === 'working' || q.type === 'timeline'
        ? git(q)
        : index.execute(q),
  );
  vi.stubGlobal('yggdrasil', { query, github: { request: async () => pull, cancel: vi.fn() } });
  const start: Snapshot = {
    mode: '2d',
    current: {
      path: view === 'Map' ? destination : path,
      line,
      view,
      root: view === 'Map' ? destination : path,
      depth: 1,
    },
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
    if (delta === 'batched') {
      // The monitor accepted this deletion, but React committed only the next render.
      const skipped = {
        ...previous,
        summary: { ...previous.summary, updated: previous.summary.updated + 1 },
        changes: { added: [], removed: [destination], modified: [], total: 1 },
      };
      continueWorkspace(previous, skipped);
      previous = skipped;
      publish({ added: [], removed: [], modified: [path], total: 1 });
      return;
    }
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
  await screen.findByLabelText('Source code', {}, { timeout: 10000 });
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
      await screen.findByLabelText('Source code', {}, { timeout: 10000 });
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

it.each(['active', 'Back', 'Forward', 'batched'])(
  'repairs an omitted map root deletion on the %s entry',
  async (entry) => {
    const { removeDestination, publish, query } = await open('Map');
    await click('Select ' + path);
    await screen.findByText('Map · ' + path);
    if (entry === 'Back') {
      await click('Source');
      await screen.findByLabelText('Source code', {}, { timeout: 10000 });
    } else if (entry === 'Forward') {
      back();
      await screen.findByText('Map · ' + destination);
    }
    query.mockClear();
    await removeDestination(entry === 'batched' ? 'batched' : 'truncated');
    if (entry === 'Back' || entry === 'Forward') {
      // A later complete delta does not include the earlier deletion either.
      publish({ added: [], removed: [], modified: [path], total: 1 });
      if (entry === 'Back') back();
      else fireEvent.click(screen.getByTitle('Forward (Alt+Right)'));
    }
    await screen.findByText('Select ' + path);
    const graph: Graph = JSON.parse(screen.getByTestId('map').textContent!);
    expect(graph.nodes.map((node) => node.path)).toEqual([path]);
    expect(query).toHaveBeenCalledWith({ type: 'graph', path, depth: 1 });
    expect(screen.queryByText(/not in the active workspace/)).toBeNull();
  },
);

const unrelated = { added: [], modified: [destination], removed: [], total: 1 };
async function source() {
  const content = await screen.findByLabelText('Source code', {}, { timeout: 10000 });
  return EditorView.findFromDOM(content)!;
}
function selectCheckout(view: EditorView) {
  const anchor = view.state.doc.toString().indexOf('checkout');
  const selection = { anchor, head: anchor + 'checkout'.length };
  act(() => view.dispatch({ selection }));
  return selection;
}

it('restores the exact selection in unchanged Source and traces the selected line', async () => {
  const { publish, query } = await open('Source');
  const selection = selectCheckout(await source());
  expect(screen.getByText('Find definition')).toBeVisible();
  publish(unrelated);
  expect(screen.queryByLabelText('Source code')).toBeNull();
  const restored = await source();
  expect(restored.state.selection.main).toMatchObject(selection);
  expect(screen.getByText('Find definition')).toBeVisible();
  fireEvent.click(screen.getByTitle('Trace flow at cursor'));
  await waitFor(
    () => expect(query).toHaveBeenCalledWith(expect.objectContaining({ type: 'knowledge', path, line: 2 })),
    { timeout: 10000 },
  );
});

it('applies a repeated request even after the user moved the cursor, without duplicating history', async () => {
  await open('Source');
  const view = await source();
  const field = screen.getByLabelText('Go to line');
  selectCheckout(view);
  fireEvent.submit(field.closest('form')!);
  expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 0 });
  expect(screen.getByTitle('Back (Alt+Left)')).toBeDisabled();
});

it('pins and announces the displayed line when a requested source location is outside the file', async () => {
  await open('Source', 99999);
  const view = await source();
  expect(view.state.selection.main.anchor).toBe(view.state.doc.line(2).from);
  expect(screen.getByText('Line outside file')).toBeVisible();
  expect(screen.getByText('Source · ' + path + ' · line 2')).toBeInTheDocument();
  fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
  expect(await screen.findByTitle('Open ' + path + ' at line 2')).toBeVisible();
});

it('resets the selection on deliberate line navigation and when the displayed source changes', async () => {
  const { removeDestination } = await open('Source');
  const view = await source();
  selectCheckout(view);
  const field = screen.getByLabelText('Go to line');
  fireEvent.change(field, { target: { value: '2' } });
  fireEvent.submit(field.closest('form')!);
  expect(view.state.selection.main.anchor).toBe(view.state.doc.line(2).from);
  expect(view.state.selection.main.empty).toBe(true);
  back();
  expect(view.state.selection.main.anchor).toBe(0);
  selectCheckout(view);
  // The path, requested line and page stay the same. Only the text changed.
  await removeDestination();
  const changed = await source();
  expect(changed.state.doc.lines).toBe(1);
  expect(changed.state.selection.main).toMatchObject({ anchor: 0, head: 0 });
  expect(screen.queryByText('Find definition')).toBeNull();
});

it('keeps the data flow mode on Back after an unrelated revision', async () => {
  const { publish } = await open('Flow');
  await click('Data flow');
  await click('Source');
  await source();
  publish(unrelated);
  await source();
  back();
  expect(await screen.findByText('Data flow')).toHaveAttribute('aria-pressed', 'true');
});

it('keeps an OTLP import through a monitor update and explicitly traces code without losing the capture', async () => {
  const { publish, query } = await open('Flow');
  await click('Recorded trace');
  const terminate = vi.fn();
  const traces = parseOTLP(readFileSync('scripts/fixtures/checkout.otlp.json', 'utf8'));
  let finish!: () => void;
  vi.stubGlobal(
    'Worker',
    class {
      terminate = terminate;
      onmessage!: (event: { data: { traces: typeof traces } }) => void;
      postMessage() {
        finish = () => this.onmessage({ data: { traces } });
      }
    },
  );
  fireEvent.change(screen.getByLabelText('Open OTLP trace'), {
    target: { files: [new File(['{}'], 'checkout.json')] },
  });
  expect(screen.getByText('Cancel import')).toBeVisible();
  query.mockClear();
  publish(unrelated);
  await waitFor(() => expect(query).toHaveBeenCalledWith({ type: 'detail', path }));
  expect(screen.getByText('Cancel import')).toBeVisible();
  expect(terminate).not.toHaveBeenCalled();
  act(() => finish());
  expect(terminate).toHaveBeenCalledOnce();
  expect(screen.getByText('checkout.json')).toBeVisible();
  await click('Source');
  await source();
  query.mockClear();
  fireEvent.click(screen.getByTitle('Trace flow at cursor'));
  await waitFor(() =>
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ type: 'knowledge', path, line: 2 })),
  );
  expect(screen.getByText('Call tree')).toHaveAttribute('aria-pressed', 'true');
  await click('Recorded trace');
  expect(screen.getByText('checkout.json')).toBeVisible();
});

it.each([false, true])(
  'restores GitHub on Back without restoring credentials (monitor update: %s)',
  async (reindex) => {
    const { publish } = await open('Review');
    await click('GitHub');
    fireEvent.change(await screen.findByLabelText('GitHub repository', {}, { timeout: 10000 }), {
      target: { value: 'org/orders' },
    });
    fireEvent.change(screen.getByLabelText('GitHub token'), { target: { value: 'fixture' } });
    fireEvent.change(screen.getByLabelText('Pull request number'), { target: { value: '1' } });
    // Flush the simulated request and proof independently. The handoff is
    // complete once Workbench switches views, regardless of editor loading.
    for (const label of ['Open PR', 'Open local file']) {
      await act(async () => {
        fireEvent.click(screen.getByText(label, { selector: 'button' }));
      });
    }
    expect(screen.getByLabelText('Source view')).toBeInTheDocument();
    if (reindex) publish(unrelated);
    back();
    expect(await screen.findByText('+new', {}, { timeout: 10000 })).toBeVisible();
    fireEvent.click(screen.getByText('Repository settings'));
    expect(screen.getByLabelText('GitHub token')).toHaveValue('');
    expect(screen.getByLabelText('GitHub repository')).toHaveValue('org/orders');
  },
);

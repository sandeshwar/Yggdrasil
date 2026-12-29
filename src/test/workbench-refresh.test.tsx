import { knowledge } from '../shared/knowledge';
import { useDomMethods } from './domMethods';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { workspaceSession } from '../renderer/session';
import { useContext } from 'react';
import { IndexRevision } from '../renderer/ui';
import { Flow } from '../renderer/flow/Flow';
import { App } from '../renderer/App';
import { checkBoundaries } from '../shared/boundaries';
import type { DebugBridge, DebugRequest, DebugState } from '../shared/debugger';
import type { TelemetryBridge, TraceSnapshot } from '../shared/telemetry';
import type { Detail, IndexStatus, Query, Workspace } from '../shared/platform';
import { simulate } from '../shared/simulation';

vi.mock('../renderer/map/DependencyMap', () => ({
  default: function MapRevision() {
    return <output data-testid="revision">{useContext(IndexRevision)}</output>;
  },
}));
vi.mock('../renderer/systems/Systems', () => ({ Systems: () => null }));
vi.mock('../renderer/Source', () => ({ default: () => <div>Source editor</div> }));

const detail: Detail = {
  path: 'cart.js',
  language: 'JavaScript',
  bytes: 20,
  lines: 1,
  imports: [],
  dependents: [],
  symbols: [],
};
const workspace: Workspace = {
  id: 'shop',
  name: 'Shop',
  location: 'repo',
  entry: detail.path,
  summary: { files: 2, symbols: 0, edges: 0, skipped: 0, languages: [], updated: 1 },
};
const title = document.title;
useDomMethods();
beforeEach(() => {
  vi.stubGlobal('innerWidth', 680);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.title = title;
});

async function open(
  query: (q: Query) => Promise<unknown>,
  bridge?: DebugBridge,
  telemetry?: TelemetryBridge,
) {
  const listeners = new Set<(status: IndexStatus) => void>();
  const status = { id: workspace.id, enabled: true, watching: 1, limited: false };
  vi.stubGlobal('yggdrasil', {
    query,
    debugger: bridge,
    telemetry,
    onProgress: () => () => {},
    open: async (id: string) =>
      id === 'demo' ? workspace : { ...workspace, name: 'Other checkout', location: 'other' },
    refresh: async () => ({ ...workspace, summary: { ...workspace.summary, updated: 4 } }),
    monitor: {
      status: async () => status,
      subscribe: (fn: (status: IndexStatus) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  });
  render(<App desktop />);
  await screen.findByText('Shop');
  return (updated: number, summary: Partial<Workspace['summary']> = {}) => {
    const next = {
      ...workspace,
      summary: { ...workspace.summary, ...summary, updated },
      changes: { added: [], removed: [], modified: ['other.js'], total: 1 },
    };
    act(() => {
      for (const listener of listeners) listener({ ...status, workspace: next });
    });
    return next;
  };
}

it('keeps footer focus when a watched save reloads the narrow Inspector', async () => {
  const update = await open(async (q) => (q.type === 'detail' ? detail : undefined));
  fireEvent.click(screen.getByText('Source'));
  await screen.findByText('Source editor');
  const toggle = screen.getByTitle('Toggle inspector');
  fireEvent.click(toggle);
  const ask = await screen.findByTitle('Ask Auri about cart.js');
  expect(ask).toHaveFocus();
  const footer = screen.getByTitle('Workspace details');
  footer.focus();
  update(2);
  const reloaded = await screen.findByTitle('Ask Auri about cart.js');
  expect(reloaded).not.toBe(ask);
  expect(footer).toHaveFocus();
  reloaded.focus();
  fireEvent.keyDown(reloaded, { key: 'Escape' });
  expect(toggle).toHaveFocus();
  expect(screen.queryByTitle('Hide inspector')).toBeNull();
});

it('keeps the debugger attached during a detail reload and detaches once on leaving Flow', async () => {
  let notify!: (state: DebugState) => void;
  const request = vi.fn(async ({ kind, workspace, connection }: DebugRequest) => {
    if (kind === 'attach')
      notify({ workspace, connection, status: 'attached', started: false, breakpoints: [], stops: [] });
  });
  let resolve!: (value: Detail) => void;
  const pending = new Promise<Detail>((done) => {
    resolve = done;
  });
  const load = vi.fn(async () => detail);
  const update = await open(
    async (q) => {
      if (q.type === 'detail') return load();
      if (q.type === 'source') return ['return total;'];
    },
    {
      request,
      onChange: (fn) => {
        notify = fn;
        return () => {};
      },
    },
  );
  fireEvent.click(screen.getByText('Flow'));
  fireEvent.click(await screen.findByText('Live debugger', {}, { timeout: 10000 }));
  fireEvent.change(screen.getByLabelText('Node inspector URL'), {
    target: { value: 'ws://127.0.0.1:9229/1b0b282f-9683-48a7-8d24-3182d91227f4' },
  });
  fireEvent.click(screen.getByText('Attach debugger'));
  await screen.findByText('Attached');
  const { connection } = request.mock.calls[0][0];
  load.mockImplementationOnce(() => pending);
  update(2);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Attached')).toBeInTheDocument();
  expect(request).toHaveBeenCalledOnce();
  await act(async () => resolve({ ...detail }));
  expect(await screen.findByText('return total;')).toBeInTheDocument();
  expect(request).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('Source'));
  await screen.findByText('Source editor');
  // React can show the destination before the outgoing tab's passive cleanup.
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request).toHaveBeenLastCalledWith({ kind: 'detach', connection, workspace: workspace.id });
}, 15000);

it.each(['Refresh index', 'Open folder'])(
  'rechecks drafts after an automatic revision while in Source and clears them on %s',
  async (action) => {
    const files = [detail, { path: 'other.js' }];
    const link = { from: 'other.js', to: detail.path, line: 1, typeOnly: false, relative: true };
    let imports: (typeof link)[] = [];
    const update = await open(async (q) => {
      if (q.type === 'detail') return detail;
      if (q.type === 'simulation') return simulate(files, imports, q);
      if (q.type === 'boundaries') return checkBoundaries(files, imports, q.policy);
    });
    fireEvent.click(screen.getByText('Architecture', { selector: 'button' }));
    fireEvent.click(await screen.findByText('Boundaries', {}, { timeout: 10000 }));
    // Boundaries loads in its own lazy chunk after the Architecture tab.
    await screen.findByText('Add rule', {}, { timeout: 10000 });
    for (const [name, value] of [
      ['Rule ID', 'cart'],
      ['From', 'other.js'],
      ['To', detail.path],
    ])
      fireEvent.change(screen.getByLabelText(name), { target: { value } });
    fireEvent.click(screen.getByText('Add rule'));
    await screen.findByText('No violations found');
    fireEvent.click(screen.getByText('Refactoring simulator'));
    fireEvent.change(await screen.findByLabelText('New path', {}, { timeout: 10000 }), {
      target: { value: 'checkout.js' },
    });
    fireEvent.click(screen.getByLabelText('Exclude type-only imports'));
    fireEvent.click(screen.getByText('Add to plan'));
    const jump = await screen.findByTitle('Open cart.js', {}, { timeout: 5000 });
    expect(screen.getByText('Import review · 0')).toBeInTheDocument();
    fireEvent.click(jump);
    await screen.findByText('Source editor');

    imports = [link];
    const indexed = update(2);
    expect(workspaceSession(indexed)).toBe(workspace);
    fireEvent.click(screen.getByTitle('Back (Alt+Left)'));
    expect(await screen.findByLabelText('Exclude type-only imports')).toBeChecked();
    expect(screen.getByTitle('Remove change 1')).toBeInTheDocument();
    await screen.findByText('Import review · 1');
    fireEvent.click(screen.getByText('Boundaries'));
    await screen.findByText('Errors found');
    expect(screen.getByLabelText('Remove rule cart')).toBeInTheDocument();
    imports = [];
    update(3);
    await screen.findByText('No violations found');

    if (action === 'Refresh index') {
      fireEvent.click(screen.getByTitle(action));
      await waitFor(() => expect(screen.queryByLabelText('Remove rule cart')).not.toBeInTheDocument());
    } else {
      fireEvent.click(screen.getByText(action));
      await screen.findByText('Other checkout');
      fireEvent.click(screen.getByText('Architecture', { selector: 'button' }));
      fireEvent.click(await screen.findByText('Boundaries'));
    }
    await screen.findByText('Add rule');
    expect(screen.queryByLabelText('Remove rule cart')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Refactoring simulator'));
    expect(await screen.findByLabelText('Exclude type-only imports')).not.toBeChecked();
    expect(screen.queryByTitle('Remove change 1')).not.toBeInTheDocument();
  },
  15000,
);

it.each(['before', 'after'])(
  'keeps the latest monitor generation delivered %s manual detail completion',
  async (order) => {
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const load = vi.fn(async () => detail);
    const publish = await open(async (q) => {
      if (q.type === 'detail') return load();
      if (q.type === 'graph')
        return { nodes: [{ path: detail.path, language: detail.language }], edges: [], truncated: false };
    });
    expect(await screen.findByTestId('revision')).toHaveTextContent('1');
    await waitFor(() => expect(load).toHaveBeenCalled());
    load.mockClear().mockImplementationOnce(async () => {
      await gate;
      return detail;
    });
    fireEvent.click(screen.getByTitle('Refresh index'));
    await waitFor(() => expect(load).toHaveBeenCalledOnce());
    const newer = () => publish(5, { files: 17, warnings: ['New scan warning'] });
    if (order === 'before') newer();
    await act(async () => {
      resume();
      await gate;
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    if (order === 'after') newer();
    publish(3);
    expect(await screen.findByTestId('revision')).toHaveTextContent('5');
    expect(document.querySelector('footer.status')).toHaveTextContent('17 files');
    expect(screen.getByText('Scan warnings')).toBeVisible();
  },
);

it.each(['Source', 'Refresh index', 'Open folder'])(
  'keeps a revealed receiver token through a monitor read and clears it and the import on %s',
  async (leave) => {
    const state: TraceSnapshot = { errors: 0, rejected: 0, spans: 0, traces: 0, evicted: 0 };
    const telemetry: TelemetryBridge = {
      request: async ({ kind }) => {
        if (kind === 'start') {
          state.endpoint = 'http://127.0.0.1:31000/v1/traces';
          return { ...state, token: 'fixture' };
        }
        return { ...state };
      },
      onChange: () => () => {},
    };
    const load = vi.fn(async () => detail);
    const update = await open(async (q) => (q.type === 'detail' ? load() : undefined), undefined, telemetry);
    fireEvent.click(screen.getByText('Flow'));
    fireEvent.click(await screen.findByText('Recorded trace', {}, { timeout: 10000 }));
    fireEvent.click(screen.getByText('Live traces'));
    fireEvent.click(screen.getByText('Start receiver'));
    fireEvent.click(await screen.findByText('Reveal token'));
    expect(screen.getByLabelText('Authorization')).toHaveValue('Bearer fixture');
    const terminate = vi.fn();
    vi.stubGlobal(
      'Worker',
      class {
        terminate = terminate;
        postMessage() {}
      },
    );
    fireEvent.change(screen.getByLabelText('Open OTLP trace'), {
      target: { files: [new File(['{}'], 'capture.json')] },
    });
    let resolve!: (value: Detail) => void;
    load.mockImplementationOnce(
      () =>
        new Promise<Detail>((done) => {
          resolve = done;
        }),
    );
    update(2);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Authorization')).toHaveValue('Bearer fixture');
    await act(async () => resolve({ ...detail }));
    expect(screen.getByLabelText('Authorization')).toHaveValue('Bearer fixture');
    expect(terminate).not.toHaveBeenCalled();
    fireEvent.click(leave === 'Refresh index' ? screen.getByTitle(leave) : screen.getByText(leave));
    await waitFor(() => expect(terminate).toHaveBeenCalledOnce());
    expect(screen.queryByDisplayValue('Bearer fixture')).toBeNull();
    if (leave !== 'Refresh index') fireEvent.click(screen.getByText('Flow'));
    fireEvent.click(await screen.findByText('Recorded trace'));
    fireEvent.click(screen.getByText('Live traces'));
    expect(await screen.findByText(/Rotate to obtain a new token/)).toBeVisible();
    expect(screen.queryByText('Reveal token')).toBeNull();
  },
);

it('keeps the Impact controls and refreshes the selected trace through a delayed detail read', async () => {
  let resolve!: (value: Detail) => void;
  const pending = new Promise<Detail>((done) => {
    resolve = done;
  });
  const load = vi.fn(async () => detail);
  const trace = vi.fn(async () => ({ path: ['b.ts', detail.path] }));
  const update = await open(async (q) => {
    if (q.type === 'detail') return load();
    if (q.type === 'impact')
      return {
        affected: [
          { path: 'b.ts', depth: 1 },
          { path: 'c.ts', depth: 2 },
        ],
        cycle: [],
        truncated: false,
      };
    if (q.type === 'trace') return trace();
  });
  fireEvent.click(screen.getByText('Impact'));
  fireEvent.change(await screen.findByLabelText('Dependency group'), { target: { value: 'direct' } });
  fireEvent.change(screen.getByLabelText('Filter affected files'), { target: { value: 'b.ts' } });
  fireEvent.click(screen.getByText('Trace'));
  await waitFor(() => expect(trace).toHaveBeenCalledOnce());
  load.mockImplementationOnce(() => pending);
  update(2);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Change impact')).toBeNull();
  await act(async () => resolve({ ...detail }));
  expect(await screen.findByLabelText('Filter affected files')).toHaveValue('b.ts');
  expect(screen.getByLabelText('Dependency group')).toHaveValue('direct');
  expect(screen.getByText('Trace')).toHaveAttribute('aria-expanded', 'true');
  await waitFor(() => expect(trace).toHaveBeenCalledTimes(2));
});

it.each([
  'export const quote = () => 0, charge = () => save();',
  'export function charge(done = () => {}) { save(); done(); }',
])(
  'focuses the cross-file callable even when another declaration shares the line in %s',
  async (definition) => {
    const lib = 'lib.js';
    const index = {
      detail: (path: string): Detail => ({
        ...detail,
        path,
        lines: 2,
        imports: path === lib ? [] : [{ line: 1, target: lib, specifier: './lib' }],
      }),
      readSource: (path: string) =>
        path === lib ? definition + '\nfunction save() {}' : "import {charge} from './lib'; charge();",
    };
    const update = await open(async (q) => {
      if (q.type === 'detail') return index.detail(q.path);
      if (q.type === 'knowledge') return knowledge(index, q);
    });
    fireEvent.click(screen.getByText('Flow'));
    fireEvent.click(await screen.findByTitle('Focus on charge', {}, { timeout: 10000 }));
    await screen.findByTitle('Open lib.js at line 2');
    expect(screen.getByLabelText('Entry point')).toHaveDisplayValue('charge · L1');
    update(2);
    await screen.findByTitle('Focus on save');
    expect(screen.getByLabelText('Entry point')).toHaveDisplayValue('charge · L1');
  },
  15000,
);

it('restores the Impact group and query with Back without adding history for typing', async () => {
  await open(async (q) => {
    if (q.type === 'detail') return { ...detail, path: q.path };
    if (q.type === 'impact')
      return {
        affected: [
          { path: 'b.ts', depth: 1 },
          { path: 'c.ts', depth: 2 },
        ],
        cycle: [],
        truncated: false,
      };
  });
  fireEvent.click(screen.getByText('Impact'));
  fireEvent.change(await screen.findByLabelText('Dependency group'), { target: { value: 'direct' } });
  fireEvent.change(screen.getByLabelText('Filter affected files'), { target: { value: 'b.ts' } });
  fireEvent.click(screen.getByTitle('b.ts'));
  await screen.findByText('Source editor');
  fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
  expect(await screen.findByLabelText('Filter affected files')).toHaveValue('b.ts');
  expect(screen.getByLabelText('Dependency group')).toHaveValue('direct');
  fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
  await screen.findByText('Source editor');
  fireEvent.click(screen.getByText('Impact'));
  expect(await screen.findByLabelText('Filter affected files')).toHaveValue('');
  expect(screen.getByLabelText('Dependency group')).toHaveValue('all');
});

it('does not transfer Flow focus to a different class when a duplicate method is renamed', async () => {
  let code = `class A:
    def charge(self): saveA()
class B:
    def charge(self): saveB()
def saveA(): pass
def saveB(): pass`;
  const file = { ...detail, path: 'cart.py', language: 'Python', lines: 6 };
  const index = { detail: () => file, readSource: () => code };
  vi.stubGlobal('yggdrasil', {
    query: async (q: Query) => q.type === 'knowledge' && knowledge(index, q),
  });
  const view = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Flow detail={file} go={vi.fn()} line={1} />
    </IndexRevision.Provider>
  );
  const ui = render(view(1));
  const second = await screen.findByRole('option', { name: 'charge · L4' });
  fireEvent.change(screen.getByLabelText('Entry point'), {
    target: { value: (second as HTMLOptionElement).value },
  });
  await screen.findByTitle('Focus on saveB');
  code = code.replace('charge(self): saveB', 'pay(self): saveB');
  ui.rerender(view(2));
  await screen.findByRole('option', { name: 'pay · L4' });
  expect(screen.getByLabelText('Entry point')).toHaveDisplayValue(/Module scope/);
  expect(screen.getByText(/previous entry point could not be identified/)).toBeVisible();
  expect(screen.queryByTitle('Focus on saveA')).toBeNull();
});

it('rebinds the selected Flow entry after insertion and warns if it becomes ambiguous', async () => {
  let code = 'function start() {}\nfunction charge(){ save() }\nfunction save(){}';
  const index = {
    detail: () => ({ ...detail, lines: code.split('\n').length }),
    readSource: () => code,
  };
  const update = await open(async (q) => {
    if (q.type === 'detail') return index.detail();
    if (q.type === 'knowledge') return knowledge(index, q);
  });
  fireEvent.click(screen.getByText('Flow'));
  const charge = await screen.findByRole('option', { name: 'charge · L2' }, { timeout: 10000 });
  fireEvent.change(screen.getByLabelText('Entry point'), {
    target: { value: (charge as HTMLOptionElement).value },
  });
  await screen.findByTitle('Focus on save');
  update(2);
  await screen.findByTitle('Focus on save');
  code = code.replace('function charge', 'function quote(){}\nfunction charge');
  update(3);
  await screen.findByTitle('Focus on save');
  expect(screen.getByLabelText('Entry point')).toHaveDisplayValue('charge · L3');
  code += '\nfunction charge(){}';
  update(4);
  await screen.findByText(/previous entry point could not be identified/);
  expect(screen.getByLabelText('Entry point')).toHaveDisplayValue(/Module scope/);
}, 20000);

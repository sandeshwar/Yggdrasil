import { File as NodeFile } from 'node:buffer';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Assistant from '../renderer/assistant/Assistant';
import * as ui from '../renderer/ui';
import { MemoryIndex } from '../renderer/browser/memory';
import { captures } from '../renderer/flow/captures';
import { Workbench } from '../renderer/Workbench';
import { initialConnection } from '../shared/model';
import type { Detail, Query, Workspace } from '../shared/platform';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('offers valid local prompts and identifies saved findings as local search results', async () => {
  const names = ['id', 'get', 'go', 'lookup', 'lookup', 'getOrders', 'submit', 'cancel'];
  const detail: Detail = {
    path: 'orders.ts',
    language: 'TypeScript',
    lines: 10,
    bytes: 200,
    imports: [],
    dependents: [],
    symbols: names.map((name, i) => ({ name, line: i + 1, kind: 'function' })),
  };
  const workspace: Workspace = {
    id: 'demo',
    name: 'test',
    location: 'repo',
    entry: detail.path,
    summary: { files: 1, symbols: names.length, edges: 0, updated: 1, skipped: 0, languages: [] },
  };
  const query = vi.fn(async ({ type }: { type: string }) =>
    type === 'inspect'
      ? { issues: [], duplicates: [], cycle: [], tests: [], direct: 0, reachable: 0, filesChecked: 0 }
      : { terms: ['lookup'], matches: [{ path: detail.path, line: 4, reason: 'Symbol' }] },
  );
  vi.stubGlobal('yggdrasil', { query });
  const download = vi.spyOn(ui, 'download').mockImplementation(() => {});
  const { container } = render(
    <Assistant
      workspace={workspace}
      detail={detail}
      selection={{ path: detail.path, line: 1 }}
      line={1}
      go={vi.fn()}
      stackText=""
      expand={vi.fn()}
      refresh={vi.fn()}
      connection={initialConnection}
      configure={vi.fn()}
    />,
  );
  expect(Array.from(container.querySelectorAll('.auri-prompts button'), (el) => el.textContent)).toEqual([
    'lookup',
    'getOrders',
    'submit',
  ]);
  fireEvent.click(screen.getByText('lookup'));
  fireEvent.keyDown(screen.getByLabelText('Ask Auri'), { key: 'Enter' });
  fireEvent.click(await screen.findByText('Save findings'));
  expect(query).toHaveBeenCalledWith({ type: 'investigate', query: 'lookup' });
  expect(download).toHaveBeenCalledWith('auri-findings.txt', expect.stringContaining('Local search results'));
  expect(download.mock.calls[0][1]).toContain('orders.ts:4');
  expect(download.mock.calls[0][1]).not.toContain('Model output');
});

it.each([
  ['browser', false],
  ['desktop', false],
  ['browser', true],
  ['desktop', true],
] as const)(
  'opens the cited symbol in Impact from a %s answer (previous selection: %s)',
  async (platform, alreadyOpen) => {
    const path = 'orders.ts';
    const file = new NodeFile(
      [
        'export function hello() {}\nexport function second() {}\nexport function lookupCart() {}\nexport function checkout() { lookupCart(); }',
      ],
      path,
    );
    const index = await MemoryIndex.build({
      name: 'orders',
      skipped: 0,
      files: new Map([[path, file as unknown as File]]),
    });
    const desktop = platform === 'desktop';
    const query = async (q: Query) => index.execute(q);
    const assistant = desktop
      ? {
          ask: async () => ({
            answer: 'Look here',
            findings: [{ path, line: 3, title: 'Match', detail: 'Definition · lookupCart' }],
          }),
          loadConnection: async () => ({
            connection: { endpoint: 'http://localhost:11434/v1/chat/completions', model: 'test', key: '' },
            warning: '',
          }),
          cancel: vi.fn(),
          lastEdit: async () => undefined,
        }
      : undefined;
    vi.stubGlobal('yggdrasil', { query, assistant });
    vi.stubGlobal('innerWidth', alreadyOpen ? 860 : 680);
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true });
    try {
      const download = vi.spyOn(ui, 'download').mockImplementation(() => {});
      render(
        <Workbench
          workspace={{
            id: 'orders',
            name: 'orders',
            location: 'repo',
            entry: path,
            summary: index.summary(),
          }}
          desktop={desktop}
          selected={{}}
          choose={vi.fn()}
          pick={vi.fn()}
          refresh={vi.fn()}
          blocked={false}
          start={{
            mode: '2d',
            current: { path, line: 1, view: 'Impact', root: path, depth: 1 },
            auri: { path, line: 1 },
          }}
        />,
      );
      const input = await screen.findByLabelText('Ask Auri', {}, { timeout: 10000 });
      const expand = async () => fireEvent.click(await screen.findByText('Simulate removing a symbol'));
      const selectSecond = () =>
        fireEvent.change(screen.getByLabelText('Symbol to remove'), {
          target: {
            value: (screen.getByText('second · L2', { selector: 'option' }) as HTMLOptionElement).value,
          },
        });
      if (alreadyOpen) {
        await expand();
        await screen.findByLabelText('Symbol to remove', {}, { timeout: 5000 });
        selectSecond();
        expect(screen.getByLabelText('Symbol to remove')).toHaveDisplayValue('second · L2');
      }
      fireEvent.change(input, { target: { value: 'lookupCart' } });
      if (desktop) await waitFor(() => expect(screen.getByLabelText('Send to model')).toBeEnabled());
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText('Match · orders.ts L3');
      if (!desktop) {
        fireEvent.change(input, { target: { value: 'id' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(await screen.findByRole('alert')).toHaveTextContent(/at least three characters/);
        expect(input).toHaveValue('id');
        expect(screen.getByText('Definition · lookupCart')).toBeInTheDocument();
        fireEvent.click(screen.getByText('Save findings'));
        expect(download).toHaveBeenCalledWith('auri-findings.txt', expect.stringContaining('orders.ts:3'));
      }
      const follow = () => fireEvent.click(screen.getAllByText('Check impact')[0]);
      follow();
      if (!alreadyOpen) await expand();
      expect(await screen.findByLabelText('Symbol to remove', {}, { timeout: 5000 })).toHaveDisplayValue(
        'lookupCart · L3',
      );
      expect(screen.getByText('checkout · orders.ts')).toBeVisible();
      if (!alreadyOpen) return;
      // The second citation targets the current navigation line again.
      selectSecond();
      expect(screen.queryByText('checkout · orders.ts')).toBeNull();
      follow();
      expect(screen.getByLabelText('Symbol to remove')).toHaveDisplayValue('lookupCart · L3');
      expect(screen.getByText('checkout · orders.ts')).toBeVisible();
    } finally {
      if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  },
);

it.each(['Data flow', 'Recorded trace'])('opens the call tree from Auri after using %s', async (mode) => {
  const path = 'orders.ts';
  const file = new NodeFile(['export function hello() {}\n\nexport function lookupCart() {}'], path);
  const index = await MemoryIndex.build({
    name: 'orders',
    skipped: 0,
    files: new Map([[path, file as unknown as File]]),
  });
  const workspace = { id: 'orders', name: 'orders', location: 'repo', entry: path, summary: index.summary() };
  if (mode === 'Recorded trace') {
    const parent = {
      id: 'p',
      name: 'checkout',
      service: 'web',
      status: 'OK' as const,
      start: 0n,
      duration: 55n,
      depth: 0,
    };
    const child = {
      ...parent,
      id: 'c',
      parent: 'p',
      name: 'GET /orders',
      service: 'api',
      depth: 1,
      duration: 27n,
    };
    captures.set(workspace, {
      traces: [{ id: 'trace', start: 0n, duration: 55n, spans: [parent, child], missing: 0, errors: 0 }],
      index: 0,
      selected: 'p',
      active: false,
      offset: 0,
      filename: 'billing.json',
      service: '',
    });
  }
  const query = vi.fn(async (q: Query) => index.execute(q));
  vi.stubGlobal('yggdrasil', { query });
  vi.stubGlobal('innerWidth', 860);
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true });
  try {
    render(
      <Workbench
        workspace={workspace}
        desktop={false}
        selected={{}}
        choose={vi.fn()}
        pick={vi.fn()}
        refresh={vi.fn()}
        blocked={false}
        start={{
          mode: '2d',
          current: { path, line: 1, view: 'Flow', root: path, depth: 1 },
          auri: { path, line: 3 },
        }}
      />,
    );
    const click = async (name: string) =>
      fireEvent.click(await screen.findByText(name, { selector: 'button' }, { timeout: 10000 }));
    await click(mode);
    if (mode === 'Recorded trace') await screen.findByText('billing.json');
    await click('Impact');
    const field = await screen.findByLabelText('Ask Auri');
    fireEvent.change(field, { target: { value: 'lookupCart' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    query.mockClear();
    await click('Follow calls');
    const checkTree = async () => {
      await waitFor(
        () => expect(screen.getByLabelText('Entry point')).toHaveDisplayValue('lookupCart · L3'),
        { timeout: 5000 },
      );
      expect(screen.getByText('Call tree')).toHaveAttribute('aria-pressed', 'true');
      expect(query).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'knowledge', path, line: 3, direction: 'out' }),
      );
      expect(query).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'dataflow', path, line: 3 }));
    };
    await checkTree();
    await click(mode);
    if (mode === 'Recorded trace') await screen.findByText('billing.json');
    else await waitFor(() => expect(query).toHaveBeenCalledWith({ type: 'dataflow', path, line: 3 }));
    query.mockClear();
    fireEvent.click(screen.getByText('Local evidence'));
    await click('Trace static flow');
    await checkTree();
    if (mode === 'Recorded trace') {
      await click('Architecture');
      await click('Requests');
      await click('Open waterfall');
      expect(await screen.findByText('billing.json')).toBeVisible();
      expect(screen.getByText('Recorded trace')).toHaveAttribute('aria-pressed', 'true');
      expect(captures.get(workspace)).toMatchObject({ selected: 'c', active: true });
    }
  } finally {
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

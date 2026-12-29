import { File as NodeFile } from 'node:buffer';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Assistant from '../renderer/assistant/Assistant';
import * as ui from '../renderer/ui';
import { MemoryIndex } from '../renderer/browser/memory';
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

it.each(['browser', 'desktop'])('opens the cited symbol in Impact from a %s answer', async (platform) => {
  const path = 'orders.ts';
  const file = new NodeFile(['export function hello() {}\n\nexport function lookupCart() {}'], path);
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
  vi.stubGlobal('innerWidth', 680);
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true });
  try {
    const download = vi.spyOn(ui, 'download').mockImplementation(() => {});
    render(
      <Workbench
        workspace={{ id: 'orders', name: 'orders', location: 'repo', entry: path, summary: index.summary() }}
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
    fireEvent.click(screen.getByText('Check impact'));
    fireEvent.click(await screen.findByText('Simulate removing a symbol'));
    expect(await screen.findByLabelText('Symbol to remove')).toHaveDisplayValue('lookupCart · L3');
  } finally {
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

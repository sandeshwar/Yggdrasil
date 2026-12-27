import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import Assistant from '../renderer/assistant/Assistant';
import * as ui from '../renderer/ui';
import { initialConnection } from '../shared/model';
import type { Detail, Workspace } from '../shared/platform';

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

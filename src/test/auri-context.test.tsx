import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Inspector, Impact } from '../renderer/Insights';
import { Finder } from '../renderer/Search';
import type { Detail, Workspace } from '../shared/platform';

const detail: Detail = {
  path: 'src/orders.ts',
  language: 'TypeScript',
  lines: 82,
  bytes: 600,
  imports: [],
  dependents: [{ path: 'orders.test.ts', line: 13 }],
  symbols: [
    { name: 'lookup', line: 7, kind: 'function' },
    { name: 'cancel', line: 47, kind: 'function' },
  ],
};
const workspace: Workspace = {
  name: 'test',
  location: 'repo',
  entry: detail.path,
  id: 'demo',
  summary: { files: 2, symbols: 2, edges: 1, skipped: 0, updated: 1, languages: [] },
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps the inspector source jump distinct from contextual file and symbol questions', () => {
  const go = vi.fn();
  render(<Inspector detail={detail} go={go} view="Map" focus={detail.path} close={vi.fn()} copy={vi.fn()} />);
  fireEvent.click(screen.getByTitle('Ask Auri about src/orders.ts'));
  fireEvent.click(screen.getByTitle('Ask Auri about cancel in src/orders.ts at line 47'));
  fireEvent.click(screen.getByTitle('cancel · function'));
  expect(go.mock.calls).toEqual([
    [detail.path, 'Assist', 1],
    [detail.path, 'Assist', 47],
    [detail.path, 'Source', 47],
  ]);
});

it('passes the current impact location, evidence line and selected removal symbol to Auri', async () => {
  const go = vi.fn();
  const query = vi.fn(async ({ type }: { type: string }) =>
    type === 'impact'
      ? {
          affected: [{ path: 'orders.test.ts', depth: 1 }],
          truncated: false,
          cycle: [],
        }
      : {
          root: 'lookup',
          nodes: detail.symbols.map((s) => ({
            id: s.name,
            label: s.name,
            callable: true,
            path: detail.path,
            line: s.line,
            endLine: s.line,
          })),
          mode: 'calls',
          edges: [],
          unresolved: [],
          truncated: false,
        },
  );
  vi.stubGlobal('yggdrasil', { query });
  render(
    <Impact
      detail={detail}
      line={8}
      workspace={workspace}
      go={go}
      onMap={vi.fn()}
      excludeTypes={false}
      setExcludeTypes={vi.fn()}
      choose={vi.fn()}
    />,
  );
  fireEvent.click(await screen.findByTitle('Ask Auri about the impact of changing src/orders.ts'));
  fireEvent.click(screen.getByTitle('Ask Auri about orders.test.ts at line 13'));
  fireEvent.click(screen.getByText('Simulate removing a symbol'));
  fireEvent.change(await screen.findByLabelText('Symbol to remove'), { target: { value: 'cancel' } });
  fireEvent.click(screen.getByTitle('Ask Auri about removing cancel at line 47'));
  expect(go.mock.calls).toEqual([
    [detail.path, 'Assist', 8],
    ['orders.test.ts', 'Assist', 13],
    [detail.path, 'Assist', 47],
  ]);
});

it('offers Auri only for resolved frames and passes a relative path without the raw trace', async () => {
  const ask = vi.fn(),
    choose = vi.fn();
  const result = { path: detail.path, line: 1, kind: 'TypeScript', label: detail.path };
  vi.stubGlobal('yggdrasil', { query: async () => [result] });
  const proto = HTMLDialogElement.prototype;
  const before = ['showModal', 'close'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const,
  );
  try {
    Object.defineProperty(proto, 'showModal', {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(proto, 'close', { configurable: true, value: vi.fn() });
    render(
      <Finder
        initial={{ mode: 'stack' }}
        stackText={'at lookup (/private/src/orders.ts:8:10)\nat wrong (/private/foo/orders.ts:26:3)'}
        saveStack={vi.fn()}
        choose={choose}
        close={vi.fn()}
        ask={ask}
      />,
    );
    fireEvent.click(await screen.findByTitle('Ask Auri about the stack frame in src/orders.ts at line 8'));
    expect(screen.getAllByTitle(/Ask Auri/)).toHaveLength(1);
    expect(ask).toHaveBeenCalledWith({ ...result, line: 8 });
    expect(choose).not.toHaveBeenCalled();
  } finally {
    cleanup();
    for (const [key, value] of before)
      if (value) Object.defineProperty(proto, key, value);
      else Reflect.deleteProperty(proto, key);
  }
});

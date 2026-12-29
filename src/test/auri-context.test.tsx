import Assistant from '../renderer/assistant/Assistant';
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
      filters={undefined}
      setFilters={vi.fn()}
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

it('keeps a chronological chat and shares the last reply only on request', async () => {
  const ask = vi
    .fn()
    .mockResolvedValueOnce({ answer: 'First reply', findings: [] })
    .mockResolvedValueOnce({ answer: 'Second reply', findings: [] })
    .mockRejectedValueOnce(new Error('Connection interrupted'));
  vi.stubGlobal('yggdrasil', {
    query: async ({ type }: { type: string }) =>
      type === 'inspect'
        ? { issues: [], duplicates: [], cycle: [], tests: [], direct: 0, reachable: 0, filesChecked: 0 }
        : { nodes: [], edges: [], steps: [] },
    assistant: { ask, cancel: vi.fn(), lastEdit: async () => undefined },
  });
  render(
    <Assistant
      workspace={{ ...workspace }}
      detail={detail}
      selection={{ path: detail.path, line: 7 }}
      line={7}
      go={vi.fn()}
      stackText=""
      expand={vi.fn()}
      refresh={vi.fn()}
      connection={{ endpoint: 'http://localhost:11434/v1/chat/completions', model: 'test', key: '' }}
      configure={vi.fn()}
    />,
  );
  const input = screen.getByLabelText('Ask Auri');
  expect(input).toHaveValue('');
  fireEvent.click(screen.getByText('Explain'));
  expect((input as HTMLTextAreaElement).value).toContain('Explain');
  await screen.findByText(/0 direct · 0 flagged/);
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(ask).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('First reply');
  expect(input).toHaveValue('');
  expect(screen.getByLabelText('Previous answer')).not.toBeChecked();
  fireEvent.change(input, { target: { value: 'Second question' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send to model' }));
  await screen.findByText('Second reply');
  expect(JSON.parse(ask.mock.calls[1][0].evidence)).not.toHaveProperty('previousAnswer');
  expect(screen.getAllByText(/^(First|Second) reply$/).map((el) => el.textContent)).toEqual([
    'First reply',
    'Second reply',
  ]);
  fireEvent.click(screen.getByText('Follow up'));
  const remove = screen.getByRole('button', { name: 'Remove Previous answer' });
  expect(remove).toHaveTextContent('Second question');
  fireEvent.click(remove);
  expect(screen.getByLabelText('Previous answer')).not.toBeChecked();
  fireEvent.click(screen.getByText('Follow up'));
  fireEvent.change(input, { target: { value: 'Third question' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('Connection interrupted');
  expect(JSON.parse(ask.mock.calls[2][0].evidence).previousAnswer).toBe('Second reply');
  expect(input).toHaveValue('Third question');
  fireEvent.click(screen.getByText('New chat'));
  fireEvent.click(screen.getByText('Keep chat'));
  expect(input).toHaveValue('Third question');
  fireEvent.click(screen.getByText('New chat'));
  fireEvent.click(screen.getByText('Start new chat'));
  expect(screen.getByLabelText('Ask Auri')).toHaveValue('');
  expect(screen.queryByText('Second reply')).toBeNull();
  expect(screen.queryByLabelText('Previous answer')).toBeNull();
  expect(screen.queryByText('Connection interrupted')).toBeNull();
  expect(screen.getByText('Explain')).toBeVisible();
});

it('keeps excerpts visible outside the thread and removes them from the outgoing request', async () => {
  const ask = vi.fn().mockResolvedValue({ answer: '**OK**', findings: [] });
  vi.stubGlobal('yggdrasil', {
    query: async ({ type }: { type: string }) => {
      if (type === 'source') return ['const total = 10;', 'return total;'];
      if (type === 'inspect')
        return { issues: [], duplicates: [], cycle: [], tests: [], direct: 0, reachable: 0, filesChecked: 0 };
      return { nodes: [], edges: [], steps: [] };
    },
    assistant: { ask, cancel: vi.fn(), lastEdit: async () => undefined },
  });
  const go = vi.fn();
  const { container } = render(
    <Assistant
      workspace={{ ...workspace }}
      detail={detail}
      selection={{ path: detail.path, line: 7 }}
      line={7}
      go={go}
      stackText="Sensitive stack"
      expand={vi.fn()}
      refresh={vi.fn()}
      connection={{ endpoint: 'http://localhost:11434/v1/chat/completions', model: 'test', key: '' }}
      configure={vi.fn()}
    />,
  );
  const context = screen.getByText('Context');
  fireEvent.click(context);
  fireEvent.click(screen.getByLabelText('Stack trace'));
  fireEvent.keyDown(context, { key: 'Escape' });
  expect(context).toHaveAttribute('aria-expanded', 'false');
  const old = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    fireEvent.click(screen.getByText(/Inspect orders.ts/));
    await screen.findByText(/const total = 10;/);
    fireEvent.click(screen.getByText('Attach to request'));
  } finally {
    if (old) HTMLElement.prototype.scrollIntoView = old;
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
  const remove = screen.getByLabelText('Remove excerpt 1 from src/orders.ts');
  expect(remove.closest('.auri-compose')).not.toBeNull();
  fireEvent.click(screen.getByTitle('src/orders.ts L2–3'));
  expect(go).toHaveBeenCalledWith('src/orders.ts', 'Source', 2);
  fireEvent.click(screen.getByText('Preview request'));
  expect(container.querySelector('.auri-preview pre')).toHaveTextContent('const total = 10;');
  fireEvent.click(screen.getByLabelText('Close preview'));
  fireEvent.click(remove);
  fireEvent.click(screen.getByLabelText('Remove Stack trace'));
  const input = screen.getByLabelText('Ask Auri');
  fireEvent.change(input, { target: { value: 'Check this' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect((await screen.findByText('OK')).tagName).toBe('STRONG');
  expect(ask.mock.calls[0][0]).not.toHaveProperty('attachments');
  expect(JSON.parse(ask.mock.calls[0][0].evidence)).not.toHaveProperty('stackTrace');
});

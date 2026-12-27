import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveDebugger } from '../renderer/debugger/LiveDebugger';
import { parseIncident } from '../shared/incident';
import type { DebugBridge, DebugState, DebugRequest } from '../shared/debugger';

afterEach(() => vi.unstubAllGlobals());
function view(path = 'price.py') {
  let update: (s: DebugState) => void;
  let state: DebugState;
  const request = vi.fn(async (req: DebugRequest) => {
    if (req.kind === 'adapter') {
      state = {
        workspace: req.workspace,
        connection: req.connection,
        adapter: req.adapter,
        started: true,
        status: 'paused',
        breakpoints: [],
        stops: [],
        pause: {
          id: 7,
          reason: 'Pause',
          hidden: 0,
          threads: { selected: 0, names: ['private thread', 'worker'], allStopped: true },
          frames: [{ depth: 0, line: 3, column: 1, path, name: 'private function' }],
        },
      };
      update(state);
    } else if (req.kind === 'thread') {
      const pause = state.pause!;
      update({
        ...state,
        pause: {
          ...pause,
          threads: { ...pause.threads!, selected: req.index },
          frames: [
            { depth: 0, line: 12, column: 1, path: 'worker.py', name: 'private worker' },
            ...pause.frames,
          ],
        },
      });
    } else if (req.kind === 'detach') update({ ...state, status: 'disconnected', pause: undefined });
  });
  const bridge: DebugBridge = {
    request,
    onChange: (next) => {
      update = next;
      return () => {};
    },
  };
  vi.stubGlobal('yggdrasil', { query: async () => ['line'] });
  const ask = vi.fn(),
    go = vi.fn();
  render(<LiveDebugger workspace="main" initial={{ path, line: 3 }} bridge={bridge} ask={ask} go={go} />);
  return { ask, go, request };
}
const select = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const attach = () => screen.getByRole('button', { name: 'Attach debugger' });
it('requires explicit attach and restricts the runtime and port before sending a breakpoint', async () => {
  const { request } = view('app.java');
  expect(screen.getByLabelText('Runtime')).toHaveValue('java');
  expect(attach()).toBeDisabled();
  select('Adapter port', '5006');
  select('JDWP port', '5006');
  expect(attach()).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('different ports');
  select('JDWP port', '5005');
  expect(attach()).toBeEnabled();
  select('Runtime', 'rust');
  expect(screen.getByLabelText('GDB remote port')).toHaveValue(null);
  expect(attach()).toBeDisabled();
  select('Runtime', 'go');
  expect(screen.queryByRole('checkbox')).toBeNull();
  select('Adapter port', '443');
  expect(attach()).toBeDisabled();
  select('Runtime', 'node');
  expect(screen.getByLabelText('Node inspector URL')).toHaveValue('');
  expect(request).not.toHaveBeenCalled();
});
it('selects threads, keeps values private and passes only relative coordinates to Auri after detach', async () => {
  const { ask, request } = view();
  select('Adapter port', '5678');
  fireEvent.click(screen.getByLabelText(/Set a breakpoint at price/));
  expect(request).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(attach());
  });
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'adapter',
      adapter: 'python',
      port: 5678,
      breakpoint: { path: 'price.py', line: 3 },
    }),
  );
  expect(screen.queryByText('Inspect locals')).toBeNull();
  expect(screen.queryByText('Import source map')).toBeNull();
  expect(screen.queryByText('Start waiting target')).toBeNull();
  await act(async () => {
    select('Thread', '1');
  });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'thread', index: 1, stop: 7 }));
  expect(screen.getByText('worker.py · L12')).toBeInTheDocument();
  expect(ask).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByText('Disconnect and investigate with Auri'));
  });
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'detach' }));
  expect(ask).toHaveBeenCalledWith('worker.py', 12, { stackText: 'at (worker.py:12)\nat (price.py:3)' });
  expect(parseIncident(ask.mock.calls[0][2].stackText).frames).toMatchObject([
    { file: 'worker.py', line: 12 },
    { file: 'price.py', line: 3 },
  ]);
});

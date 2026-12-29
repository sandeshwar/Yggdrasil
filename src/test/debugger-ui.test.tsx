import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { IndexRevision } from '../renderer/ui';
import { LiveDebugger } from '../renderer/debugger/LiveDebugger';
import { Flow } from '../renderer/flow/Flow';
import type { DebugBridge, DebugState, DebugRequest } from '../shared/debugger';
import type { Detail, Query, Workspace } from '../shared/platform';

const detail: Detail = {
  path: 'cart.js',
  language: 'JavaScript',
  lines: 2,
  bytes: 36,
  imports: [],
  dependents: [],
  symbols: [],
};
const workspace = { id: 'cart' } as Workspace;

it(
  'requires a user attach, follows verified pauses, sends typed commands and cleans up on tab change',
  { timeout: 15000 },
  async () => {
    const old = window.yggdrasil;
    const dispose = vi.fn();
    let update: (next: DebugState) => void;
    let state: DebugState;
    const request = vi.fn(async (req: DebugRequest) => {
      if (req.kind === 'attach') {
        state = {
          workspace: req.workspace,
          connection: req.connection,
          started: false,
          status: 'attached',
          breakpoints: [],
          stops: [],
        };
        update(state);
      }
      if (req.kind === 'start') {
        const frame = { name: 'total', path: 'cart.js', line: 2, column: 3, depth: 0 };
        const pause = { id: 1, reason: 'Breakpoint', frames: [frame], hidden: 2 };
        state = {
          ...state,
          status: 'paused',
          pause,
          started: true,
          stops: [{ id: 1, reason: pause.reason, top: frame }],
        };
        update(state);
      }
      if (req.kind === 'locals' && state.pause) {
        state = {
          ...state,
          pause: {
            ...state.pause,
            locals: {
              entries: [{ scope: 'local', name: 'quantity', value: '42' }],
              index: 0,
              limited: false,
            },
          },
        };
        update(state);
      }
      if (req.kind === 'resume') {
        state = { ...state, pause: undefined, status: 'attached' };
        update(state);
      }
    });
    const bridge: DebugBridge = {
      request,
      onChange: (fn) => {
        update = fn;
        return dispose;
      },
    };
    const query = vi.fn(async (req: Query) => {
      if (req.type === 'source') return ['function total(quantity) {', 'return quantity * 4; }'];
      throw new Error('No graph');
    });
    const go = vi.fn();
    const button = (name: string) => screen.getByRole('button', { name });
    const click = async (name: string) => {
      await act(async () => {
        fireEvent.click(button(name));
      });
    };
    Object.defineProperty(window, 'yggdrasil', { value: { debugger: bridge, query }, configurable: true });
    try {
      const view = render(<Flow detail={detail} line={1} go={go} workspace={workspace} />);
      await click('Live debugger');
      const url = screen.getByLabelText('Node inspector URL');
      fireEvent.change(url, { target: { value: 'ws://example.com:9000/' } });
      expect(button('Attach debugger')).toBeDisabled();
      expect(request).not.toHaveBeenCalled();
      fireEvent.change(url, {
        target: { value: 'ws://127.0.0.1:9229/1b0b282f-9683-48a7-8d24-3182d91227f4' },
      });
      request.mockImplementationOnce(async ({ workspace, connection }) => {
        update({ workspace, connection, started: false, status: 'connecting', breakpoints: [], stops: [] });
        throw new Error('Connection interrupted');
      });
      await click('Attach debugger');
      expect(screen.getByRole('alert')).toHaveTextContent('Connection interrupted');
      fireEvent.change(screen.getByLabelText('Node inspector URL'), {
        target: { value: 'ws://127.0.0.1:9229/1b0b282f-9683-48a7-8d24-3182d91227f4' },
      });
      await click('Attach debugger');
      expect(await screen.findByText('Attached')).toBeInTheDocument();
      await screen.findByText('return quantity * 4; }');
      await click('Set breakpoint on line 2');
      expect(request).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'add', path: 'cart.js', line: 2 }),
      );
      await click('Start waiting target');
      expect(screen.getByText('Paused')).toBeInTheDocument();
      expect(screen.getByText('#0 · total')).toBeInTheDocument();
      await act(async () => update({ ...state, connection: 'unrelated', status: 'disconnected' }));
      expect(screen.queryByText('Paused')).toBeInTheDocument();
      expect(screen.queryByText('42')).toBeNull();
      await click('Inspect locals');
      expect(screen.getByText('42')).toBeInTheDocument();
      await click('Resume');
      expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'resume', stop: 1 }));
      expect(screen.queryByText('42')).toBeNull();
      await click('Disconnect and open source');
      expect(go).toHaveBeenCalledWith('cart.js', 'Source', 2);
      await click('Call tree');
      await waitFor(() =>
        expect(request).toHaveBeenLastCalledWith(
          expect.objectContaining({ kind: 'detach', connection: state.connection }),
        ),
      );
      expect(dispose).toHaveBeenCalledOnce();
      view.unmount();
    } finally {
      Object.defineProperty(window, 'yggdrasil', { value: old, configurable: true });
    }
  },
);

it('rechecks paused Node frames on revision, ignoring old reads and preserving unrelated stops', async () => {
  const hash = '1'.repeat(64);
  const frame = { path: 'cart.js', line: 2, column: 1, name: 'price', depth: 0, hash };
  let changed = false;
  let pending: Promise<string> | undefined;
  const query = vi.fn(async (q: Query) => {
    if (q.type === 'fileVersion') return pending ?? (changed ? '2'.repeat(64) : hash);
    if (q.type === 'source')
      return changed ? ['const cents = 999;', 'return 999;'] : ['const cents = 42;', 'debugger;'];
    throw Error('Unexpected query');
  });
  vi.stubGlobal('yggdrasil', { query });
  let notify!: (state: DebugState) => void;
  const request = vi.fn(async (req: DebugRequest) => {
    if (req.kind !== 'attach') return;
    notify({
      workspace: req.workspace,
      connection: req.connection,
      status: 'paused',
      started: true,
      breakpoints: [],
      stops: [{ id: 1, top: frame, reason: 'Pause' }],
      pause: {
        id: 1,
        reason: 'Pause',
        frames: [frame],
        hidden: 0,
        locals: { index: 0, entries: [{ name: 'cents', scope: 'local', value: '42' }], limited: false },
      },
    });
  });
  const bridge: DebugBridge = {
    request,
    onChange: (fn) => {
      notify = fn;
      return () => {};
    },
  };
  const go = vi.fn();
  const page = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <LiveDebugger
        workspace="checkout"
        initial={{ path: frame.path, line: 1 }}
        bridge={bridge}
        go={go}
        ask={vi.fn()}
      />
    </IndexRevision.Provider>
  );
  try {
    const view = render(page(1));
    fireEvent.change(screen.getByLabelText('Node inspector URL'), {
      target: { value: 'ws://127.0.0.1:9229/1b0b282f-9683-48a7-8d24-3182d91227f4' },
    });
    fireEvent.click(screen.getByText('Attach debugger'));
    await screen.findByText('42');
    expect((await screen.findByText('debugger;')).closest('.executing')).not.toBeNull();
    // A pending check must immediately retire the previous revision's proof.
    let resolve!: (hash: string) => void;
    pending = new Promise((done) => {
      resolve = done;
    });
    view.rerender(page(2));
    expect(screen.queryByText('42')).toBeNull();
    expect(screen.getByText('#0 · price').closest('button')).toBeDisabled();
    expect(screen.getByText('#1 · price').closest('button')).toBeDisabled();
    pending = undefined;
    changed = true;
    view.rerender(page(3));
    await screen.findByText(/Indexed source changed/);
    await act(async () => resolve(hash));
    expect((await screen.findByText('return 999;')).closest('.executing')).toBeNull();
    expect(screen.queryByText('42')).toBeNull();
    expect(screen.queryByText('Inspect locals')).toBeNull();
    expect(screen.queryByText('Import source map')).toBeNull();
    expect(screen.queryByText(/Disconnect and investigate/)).toBeNull();
    expect(screen.getByText('Disconnect and open source')).toBeDisabled();
    expect(screen.getByText('Resume')).toBeEnabled();
    changed = false;
    view.rerender(page(4));
    await screen.findByText('42');
    view.rerender(page(5));
    await screen.findByText('42');
    expect((await screen.findByText('debugger;')).closest('.executing')).not.toBeNull();
    expect(screen.getByText('Disconnect and open source')).toBeEnabled();
    expect(request).toHaveBeenCalledOnce();
    expect(go).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

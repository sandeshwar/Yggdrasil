import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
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

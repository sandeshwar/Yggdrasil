import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FeedIndicator } from '../renderer/activity/Live';
import { TraceIndicator } from '../renderer/flow/TraceIndicator';

afterEach(() => vi.unstubAllGlobals());

function setup(kind: 'feed' | 'telemetry') {
  const listeners = new Set<(workspace: string) => void>();
  const requests: {
    workspace: string;
    kind: string;
    resolve: (count?: number, endpoint?: string) => void;
    reject: () => void;
  }[] = [];
  const bridge = {
    onChange(fn: (workspace: string) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    request({ workspace, kind: action }: { workspace: string; kind: string }) {
      return new Promise((resolve, reject) => {
        requests.push({
          workspace,
          kind: action,
          resolve: (count, endpoint = 'local') =>
            resolve(count === undefined ? {} : { endpoint, spans: count, total: count }),
          reject: () => reject(new Error('Unavailable')),
        });
      });
    },
  };
  vi.stubGlobal('yggdrasil', { [kind]: bridge });
  const show = (id: string) =>
    kind === 'feed' ? <FeedIndicator id={id} open={vi.fn()} /> : <TraceIndicator id={id} />;
  const view = render(show('one'));
  const notify = (id = 'one') =>
    act(() => {
      for (const fn of listeners) fn(id);
    });
  return {
    requests,
    listeners,
    notify,
    switchTo: (id: string) => view.rerender(show(id)),
    unmount: view.unmount,
  };
}

it.each(['feed', 'telemetry'] as const)(
  'orders %s reads and scopes late results to one subscription',
  async (kind) => {
    const { requests, listeners, notify, switchTo, unmount } = setup(kind);
    notify('elsewhere');
    expect(requests).toHaveLength(1);
    notify();
    await act(async () => requests[1].resolve(12));
    await act(async () => requests[0].resolve(1));
    expect(screen.getByRole('button')).toHaveTextContent('· 12');
    notify();
    switchTo('two');
    expect(screen.queryByRole('button')).toBeNull();
    switchTo('one');
    expect(listeners.size).toBe(1);
    expect(requests.map((r) => r.workspace)).toEqual(['one', 'one', 'one', 'two', 'one']);
    expect(requests.every((r) => r.kind === 'status')).toBe(true);
    await act(async () => {
      requests[4].resolve(8);
      requests[3].resolve(6);
      requests[2].reject();
    });
    expect(screen.getByRole('button')).toHaveTextContent('· 8');
    notify();
    await act(async () => requests[5].reject());
    if (kind === 'feed') expect(screen.queryByRole('button')).toBeNull();
    else expect(screen.getByRole('button')).toHaveTextContent('Stop traces · 8');
    notify();
    unmount();
    expect(listeners.size).toBe(0);
    await act(async () => requests[6].resolve(4));
  },
);

it('keeps failed stops retryable and rejects a late status after a successful retry', async () => {
  const { requests, notify } = setup('telemetry');
  await act(async () => requests[0].resolve(3));
  fireEvent.click(screen.getByLabelText('Stop live traces'));
  expect(screen.getByRole('button')).toBeDisabled();
  expect(requests[1]).toMatchObject({ kind: 'stop', workspace: 'one' });
  await act(async () => requests[1].reject());
  notify();
  fireEvent.click(screen.getByText('Retry stop'));
  expect(requests[3].kind).toBe('stop');
  await act(async () => requests[3].resolve());
  await act(async () => requests[2].resolve(5));
  expect(screen.queryByRole('button')).toBeNull();
  notify();
  await act(async () => requests[4].resolve(7));
  expect(screen.getByRole('button')).toHaveTextContent('Stop traces · 7');
});

it('does not apply a previous receiver stop to the next workspace', async () => {
  const { requests, switchTo } = setup('telemetry');
  await act(async () => requests[0].resolve(4));
  fireEvent.click(screen.getByLabelText('Stop live traces'));
  switchTo('two');
  await act(async () => requests[2].resolve(13));
  await act(async () => requests[1].resolve());
  expect(screen.getByRole('button')).toHaveTextContent('Stop traces · 13');
});

it.each(['resolve', 'reject'] as const)(
  'ignores a late stop %s after another receiver starts in the same workspace',
  async (outcome) => {
    const { requests, notify } = setup('telemetry');
    await act(async () => requests[0].resolve(8));
    fireEvent.click(screen.getByLabelText('Stop live traces'));
    notify();
    await act(async () => requests[2].resolve(4, 'new-listener'));
    expect(screen.getByRole('button')).toBeEnabled();
    await act(async () => requests[1][outcome]());
    expect(screen.getByRole('button')).toHaveTextContent('Stop traces · 4');
    fireEvent.click(screen.getByLabelText('Stop live traces'));
    await act(async () => requests[3].resolve());
    expect(screen.queryByRole('button')).toBeNull();
  },
);

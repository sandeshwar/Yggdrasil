import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FeedBuffer } from '../main/feed';
import { LiveTraces } from '../renderer/flow/LiveTraces';
import { Live, FeedIndicator } from '../renderer/activity/Live';
import type { FeedBridge } from '../shared/live';

it.each([
  { limit: 'event count', count: 1000, path: 'cart.js' },
  { limit: 'bytes', count: 270, path: 'a'.repeat(4000) },
])('keeps an agent filter visible when the $limit limit evicts its last event', async ({ count, path }) => {
  const workspace = 'checkout';
  const feed = new FeedBuffer();
  let refresh!: (id: string) => void;
  const bridge: FeedBridge = {
    request: async () => ({ ...feed.snapshot(), agents: [] }),
    onChange: (listener) => {
      refresh = listener;
      return () => {};
    },
  };
  vi.stubGlobal('yggdrasil', { feed: bridge });
  try {
    const event = { path, action: 'read', summary: 'Read file', outcome: 'ok' } as const;
    feed.append({ ...event, actor: 'First', time: 1 });
    render(<Live id={workspace} go={vi.fn()} replay={vi.fn()} />);
    await screen.findByText('Read file');
    const select = screen.getByLabelText('Show agent');
    fireEvent.change(select, { target: { value: 'First' } });
    for (let i = 0; i < count; i++) feed.append({ ...event, actor: 'Second', time: i + 2 });
    const { events, dropped } = feed.snapshot();
    expect(dropped).toBeGreaterThan(0);
    expect(events.every((e) => e.actor === 'Second')).toBe(true);
    await act(async () => refresh(workspace));
    expect(select).toHaveDisplayValue('First');
    expect(screen.getByText('No matching events yet.')).toBeInTheDocument();
    fireEvent.change(select, { target: { value: '' } });
    expect(screen.getByText('Newest 100 of ' + events.length + ' matching events.')).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('recovers mounted subscribers after a picker blocks an in-flight read', async () => {
  const listeners = new Set<(id: string) => void>();
  const onChange: FeedBridge['onChange'] = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  let blocked = true;
  let reject!: (error: Error) => void;
  const feed: FeedBridge = {
    onChange,
    request: async (req) => {
      if (blocked) {
        if (req.kind === 'status')
          return new Promise((_, fail) => {
            reject = fail;
          });
        throw Error('Reopen your workspace.');
      }
      return {
        endpoint: 'http://127.0.0.1:1234',
        expires: 123,
        agents: [],
        total: 1,
        dropped: 0,
        events: [{ actor: 'First', action: 'note', outcome: 'ok', summary: 'Final event', time: 1 }],
      };
    },
  };
  const telemetry = {
    onChange,
    request: async () => {
      if (blocked) throw Error('Reopen your workspace.');
      return {
        endpoint: 'http://127.0.0.1:1235',
        spans: 1,
        errors: 0,
        traces: 1,
        rejected: 0,
        evicted: 0,
        recent: [],
      };
    },
  };
  vi.stubGlobal('yggdrasil', { feed });
  try {
    render(
      <>
        <Live id="checkout" go={vi.fn()} replay={vi.fn()} />
        <FeedIndicator id="checkout" open={vi.fn()} />
        <LiveTraces id="checkout" bridge={telemetry} importing={false} capture={vi.fn()} clear={vi.fn()} />
      </>,
    );
    await waitFor(() => expect(screen.getAllByText('Reopen your workspace.')).toHaveLength(2));
    blocked = false;
    await act(async () => {
      for (const notify of listeners) notify('checkout');
    });
    await act(async () => reject(Error('Reopen your workspace.')));
    expect(screen.queryByText('Reopen your workspace.')).toBeNull();
    expect(screen.getByText('Final event')).toBeInTheDocument();
    expect(screen.getByTitle('Manage live agent feed')).toHaveTextContent('Live · 1');
    expect(screen.getByText('Listening on this device')).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FeedBuffer } from '../main/feed';
import { LiveTraces } from '../renderer/flow/LiveTraces';
import { Live, FeedIndicator } from '../renderer/activity/Live';
import { Activity } from '../renderer/activity/Activity';
import { stageReplay } from '../renderer/activity/replay';
import type { Workspace } from '../shared/platform';
import type { ActivityLog } from '../shared/activity';
import type { FeedBridge, FeedSnapshot } from '../shared/live';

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

function replayFeed(
  events: ActivityLog['events'],
  recorded?: ActivityLog,
  coordination?: FeedSnapshot['coordination'],
) {
  const workspace = { id: 'checkout' } as Workspace;
  const bridge: FeedBridge = {
    request: async () => ({ agents: [], events, total: events.length, dropped: 0, coordination }),
    onChange: () => () => {},
  };
  vi.stubGlobal('yggdrasil', { feed: bridge });
  const panel = render(
    <Live id={workspace.id} recorded={recorded} go={vi.fn()} replay={(log) => stageReplay(workspace, log)} />,
  );
  return () => {
    fireEvent.click(screen.getByText('Replay snapshot'));
    panel.rerender(
      <Activity workspace={workspace} go={vi.fn()} recorded={recorded} onClearRecording={vi.fn()} />,
    );
  };
}

const edit = {
  action: 'edit',
  outcome: 'ok',
  path: 'cart.ts',
  actor: 'Builder',
  summary: 'Edited',
  time: 1,
} as const;
it.each(['recording', 'mixed', 'feed'])(
  'erases local activity from a paused %s snapshot and preserves independent feed events',
  async (source) => {
    const recorded = {
      title: 'Local recording',
      events: [{ ...edit, actor: 'Auri', time: 2, path: 'private.ts' }],
    };
    try {
      const replay = replayFeed(source === 'recording' ? [] : [edit], recorded);
      if (source !== 'recording') await screen.findByText('Edited');
      if (source === 'feed') fireEvent.click(screen.getByLabelText('Include Auri'));
      fireEvent.click(screen.getByText('Pause display'));
      replay();
      expect(screen.getByText('Export log')).toBeVisible();
      if (source !== 'feed') {
        fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'Auri' } });
        expect(screen.getByText('private.ts', { selector: 'code' })).toBeVisible();
      }
      fireEvent.click(screen.getByText('Erase recording'));
      expect(screen.queryByText('private.ts', { selector: 'code' })).toBeNull();
      if (source === 'feed') expect(screen.getByText('Export log')).toBeEnabled();
      else expect(screen.queryByText('Export log')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it('distinguishes existing multi-space labels and filters by exact identity in Live and replay', async () => {
  const names = ['QA Bot', 'QA  Bot'];
  try {
    const replay = replayFeed(
      names.map((actor, i) => ({ ...edit, actor, summary: 'Edit ' + i })),
      undefined,
      {
        baseRevision: 'r',
        partial: false,
        dependencies: [],
        overlaps: [{ path: edit.path, actors: names }],
        plans: names.map((actor) => ({
          actor,
          id: actor,
          intent: 'Update',
          baseRevision: 'r',
          paths: [edit.path],
          expires: Date.now() + 10000,
        })),
      },
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('QA Bot, QA␠␠Bot');
    for (const label of ['Show agent', 'Actor']) {
      if (label === 'Actor') replay();
      const select = screen.getByLabelText(label);
      const option = screen.getByRole('option', { name: 'QA␠␠Bot' });
      expect(option).toHaveAttribute('value', names[1]);
      fireEvent.change(select, { target: { value: names[1] } });
      expect(screen.getByText('Edit 1')).toBeVisible();
      expect(screen.queryByText('Edit 0')).toBeNull();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

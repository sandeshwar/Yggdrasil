import { CaseNote } from '../renderer/overview/Team';
import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Board } from '../renderer/overview/Board';
import { IndexRevision } from '../renderer/ui';
import type { BoardBridge, BoardEvent } from '../shared/board';
import type { Workspace } from '../shared/platform';
import { Reach } from '../renderer/systems/Impact';
import { SavedLinks } from '../renderer/systems/Repositories';
import type { FleetBridge } from '../shared/fleet';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const workspace = { id: 'checkout', name: 'payments', entry: 'index.ts' } as Workspace;
const input = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
it('prefills an owner, requests a review and keeps unsent notes through remote and local changes', async () => {
  vi.useFakeTimers();
  let hash = 'b'.repeat(64);
  const reads = vi.fn(async () => hash);
  vi.stubGlobal('yggdrasil', { query: reads });
  const events: BoardEvent[] = [];
  let room: string | undefined;
  const request = vi.fn<BoardBridge['request']>(async (req) => {
    if (req.kind === 'connect') room = 'room';
    if (req.kind === 'leave') room = undefined;
    if (req.kind === 'publish') events.push({ ...req.change, at: Date.now(), sequence: events.length + 1 });
    return { room, events: room ? events.slice() : [] };
  });
  const board = (
    <Board
      initial="cart.ts"
      workspace="local"
      bridge={{ request }}
      files={[
        {
          path: 'cart.ts',
          owners: ['@payments'],
          tests: [],
          churn: 2,
          commits: 1,
          dependents: 0,
          reason: 'history',
        },
      ]}
      ask={vi.fn()}
      go={vi.fn()}
      back={vi.fn()}
    />
  );
  const view = render(<IndexRevision.Provider value={0}>{board}</IndexRevision.Provider>);
  await tick();
  fireEvent.click(screen.getByText('Connect folder'));
  await tick();
  await tick();
  expect(screen.getByLabelText('Reviewer')).toHaveValue('@payments');
  input('Your name', 'Alex');
  input('Review note', 'Please check rounding');
  fireEvent.click(screen.getByText('Request review'));
  await tick();
  expect(events[0]).toMatchObject({
    state: 'Requested',
    author: 'Alex',
    assignee: '@payments',
    version: hash,
  });
  input('Review note', 'Draft about cents');
  events.push({ ...events[0], author: 'Sam', state: 'In review', note: 'Looking', sequence: 2 });
  await tick(3100);
  expect(screen.getByText('Post update')).toBeDisabled();
  fireEvent.click(screen.getByText('Keep note and reload assignment'));
  expect(screen.getByLabelText('Review note')).toHaveValue('Draft about cents');
  expect(screen.getByLabelText('Status')).toHaveValue('In review');
  hash = 'f'.repeat(64);
  view.rerender(<IndexRevision.Provider value={1}>{board}</IndexRevision.Provider>);
  await tick();
  expect(screen.getByText('Request review')).toBeDisabled();
  fireEvent.click(screen.getByText('Keep note and reload assignment'));
  expect(screen.getByLabelText('Status')).toHaveValue('Requested');
  expect(screen.getByLabelText('Review note')).toHaveValue('Draft about cents');
  expect(screen.getByText('Request review')).toBeEnabled();
  reads.mockRejectedValueOnce(new Error('File removed'));
  view.rerender(<IndexRevision.Provider value={2}>{board}</IndexRevision.Provider>);
  await tick();
  expect(screen.getByText(/file is unavailable/)).toBeInTheDocument();
  expect(screen.getByLabelText('Review note')).toHaveValue('Draft about cents');
  expect(screen.getByText('Request review')).toBeDisabled();
  expect(screen.getByText('Disconnect')).toBeDisabled();
  fireEvent.click(screen.getByText('Discard draft'));
  expect(screen.getByText('Disconnect')).toBeEnabled();
  view.unmount();
  const count = request.mock.calls.length;
  await tick(5000);
  expect(request).toHaveBeenCalledTimes(count);
});

it('lets a downgraded viewer discard a local draft and disconnect without publishing', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('yggdrasil', { query: async () => 'b'.repeat(64) });
  let role: 'contributor' | 'viewer' = 'contributor';
  let connected = true;
  const request = vi.fn<BoardBridge['request']>(async (req) => {
    if (req.kind === 'leave') connected = false;
    if (!connected) return { events: [] };
    return {
      room: 'room',
      events: [],
      team: {
        central: true,
        project: 'payments',
        name: 'Alex',
        role,
        members: [
          { name: 'Alex', role },
          { name: 'Sam', role: 'reviewer' },
        ],
      },
    };
  });
  render(
    <Board
      initial="cart.ts"
      workspace="local"
      bridge={{ request }}
      files={[]}
      ask={vi.fn()}
      go={vi.fn()}
      back={vi.fn()}
    />,
  );
  await tick();
  await tick();
  input('Review note', 'Check rounding');
  expect(screen.getByText('Request review')).toBeEnabled();
  role = 'viewer';
  await tick(3000);
  expect(screen.getByText('Disconnect')).toBeDisabled();
  expect(screen.getByLabelText('Review note')).toHaveValue('Check rounding');
  expect(screen.getByLabelText('Review note')).toBeDisabled();
  expect(screen.getByText('Request review')).toBeDisabled();
  fireEvent.submit(screen.getByText('Request review').closest('form')!);
  fireEvent.click(screen.getByText('Discard draft'));
  expect(screen.queryByText('Unsent drafts')).toBeNull();
  expect(screen.getByText('Disconnect')).toBeEnabled();
  fireEvent.click(screen.getByText('Disconnect'));
  await tick();
  expect(request).toHaveBeenCalledWith({ workspace: 'local', kind: 'leave' });
  expect(request.mock.calls.some(([req]) => req.kind === 'publish')).toBe(false);
  expect(screen.getByText('Connect team board')).toBeInTheDocument();
});

it('previews a test importer and returns to the original linked file without changing the selection', async () => {
  const source = vi.fn(async () => ['original source']);
  const query = vi.fn(async () => ['test source']);
  vi.stubGlobal('yggdrasil', { lab: { source }, query });
  const request = vi.fn<FleetBridge['request']>(async () => ({
    kind: 'impact',
    groups: [
      {
        repo: 'r0',
        sites: [{ path: 'consumer.test.ts', line: 1, via: 'lib', depth: 1, test: true, provider: 'r1' }],
      },
    ],
    partial: false,
    notes: [],
  }));
  render(
    <Reach
      point={{ path: 'lib.ts', line: 1, repo: 'r1' }}
      workspace={workspace}
      ask={vi.fn()}
      go={vi.fn()}
      bridge={{ request }}
    />,
  );
  await screen.findByText(/original source/);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Impact across repositories'));
  fireEvent.click(await screen.findByText(/consumer.test.ts/));
  await screen.findByText(/test source/);
  expect(query).toHaveBeenCalledWith(expect.objectContaining({ path: 'consumer.test.ts', start: 1 }));
  fireEvent.click(screen.getByText('Back to original file'));
  await screen.findByText(/original source/);
});
it('preserves the option to open in memory and only asks for the cached list on explicit selection', async () => {
  const repos = [{ alias: 'r0', files: 1, name: 'test' }];
  const update = vi.fn();
  const request = vi.fn<FleetBridge['request']>(async (req) => ({
    kind: 'links',
    saved: 1,
    cachedBytes: 1024,
    repos,
    cancelled: req.kind === 'restoreCached',
  }));
  render(
    <SavedLinks
      repos={repos}
      busy={false}
      setBusy={vi.fn()}
      id="test"
      update={update}
      bridge={{ request }}
    />,
  );
  const cached = await screen.findByText('Reopen with disk cache');
  expect(request.mock.calls.map(([r]) => r.kind)).toEqual(['saved']);
  await act(async () => {
    fireEvent.click(cached);
  });
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Reopen 1 saved link'));
  await waitFor(() => expect(update).toHaveBeenCalledWith(repos));
  expect(request.mock.calls.map(([r]) => r.kind)).toEqual(['saved', 'restoreCached', 'restore']);
});

it('previews current Auri notes on demand and appends only the chosen text to a private draft', async () => {
  const insert = vi.fn();
  const query = vi.fn(async () => [
    {
      id: 'a',
      refs: [{ path: 'cart.ts', line: 7, state: 'current' }],
      title: 'Missing total',
      note: 'Check the fallback',
    },
    { id: 'b', refs: [{ path: 'cart.ts', line: 7, state: 'changed' }], title: 'Obsolete', note: 'Old' },
    { id: 'c', refs: [{ path: 'other.ts', line: 1, state: 'current' }], title: 'Unrelated', note: 'Hidden' },
  ]);
  vi.stubGlobal('yggdrasil', { query });
  render(<CaseNote workspace="project" generation={123} path="cart.ts" existing="Draft" insert={insert} />);
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Add from Auri history'));
  const add = await screen.findByText('Insert into unsent note · Line 7');
  expect(query).toHaveBeenCalledWith({
    type: 'recall',
    workspace: 'project',
    generation: 123,
    action: 'list',
    scope: 'cases',
  });
  expect(insert).not.toHaveBeenCalled();
  expect(screen.queryByText(/Obsolete|Unrelated/)).toBeNull();
  fireEvent.click(add);
  expect(insert).toHaveBeenCalledWith('Draft\n\nMissing total\nCheck the fallback', 7);
  expect(query).toHaveBeenCalledTimes(1);
});

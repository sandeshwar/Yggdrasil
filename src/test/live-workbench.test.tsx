import { randomUUID } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentFeed } from '../main/feed';
import type { FeedSession } from '../main/coordination';
import { Workbench } from '../renderer/Workbench';
import { continueWorkspace } from '../renderer/session';
import { IndexRevision } from '../renderer/ui';
import type { FeedAction, FeedRequest } from '../shared/live';
import type { Detail, Query, Workspace } from '../shared/platform';
import { useDomMethods } from './domMethods';

vi.mock('../renderer/map/DependencyMap', () => ({ default: () => null }));
vi.mock('../renderer/assistant/Assistant', () => ({ default: () => null }));
useDomMethods();
let feed: AgentFeed;
afterEach(() => {
  feed?.close();
  vi.unstubAllGlobals();
});

const action = (input: FeedAction) => feed.request({ workspace: 'shop', ...input });
const click = (text: string) => fireEvent.click(screen.getByText(text));
const manage = () => fireEvent.click(screen.getByTitle('Manage live agent feed'));

async function openActivity() {
  click('Activity');
  // The first switch also loads the lazy Activity module.
  await screen.findByText('Import log', {}, { timeout: 5000 });
}

async function setup() {
  const path = 'cart.ts';
  const initial: Workspace = {
    id: 'shop',
    name: 'Shop',
    location: 'repo',
    entry: path,
    summary: { files: 2, symbols: 0, edges: 0, skipped: 0, languages: [], updated: 1 },
  };
  const memories = [path, 'price.ts'].map((file) => ({
    id: randomUUID(),
    title: 'Release policy',
    note: 'Private text',
    time: 1,
    refs: [{ path: file, line: 1, state: 'current' as const }],
  }));
  const detail = (path: string): Detail => ({
    path,
    language: 'TypeScript',
    lines: 1,
    bytes: 10,
    imports: [],
    dependents: [],
    symbols: [],
  });
  const checkGeneration = vi.fn(async () => {});
  const session: FeedSession = {
    project: initial,
    indexRevision: 1,
    checkGeneration,
    status: () => ({ id: 'shop', enabled: true, limited: false, watching: 1 }),
    async query(input) {
      const q = input as Query;
      if (q.type === 'recall') return memories;
      if (q.type === 'fileVersion') return 'v1';
      if (q.type === 'detail') return detail(q.path);
      throw new Error('Unexpected query');
    },
  };
  feed = new AgentFeed(vi.fn(), undefined, () => session);
  const { endpoint } = await action({ kind: 'start' });
  const { credential } = await action({
    kind: 'issue',
    actor: 'Reader',
    plans: 'view',
    decisions: memories.map(({ id, title, refs }) => ({ id, summary: title, refs })),
  });
  const post = (body: object, route = 'events') =>
    fetch(endpoint!.replace('events', route), {
      method: 'POST',
      headers: { authorization: 'Bearer ' + credential!.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect(
    (await post({ action: 'read', path: 'price.ts', line: 1, summary: 'Checked prices', outcome: 'ok' }))
      .status,
  ).toBe(204);
  const request = vi.fn((q: FeedRequest) => feed.request(q));
  const query = vi.fn((q: Query) => session.query(q));
  vi.stubGlobal('innerWidth', 880);
  vi.stubGlobal('yggdrasil', { query, feed: { request, onChange: () => () => {} } });
  const show = (workspace: Workspace) => (
    <IndexRevision.Provider value={workspace.summary.updated}>
      <Workbench
        workspace={workspace}
        desktop
        selected={{}}
        blocked={false}
        refresh={vi.fn()}
        choose={vi.fn()}
        pick={vi.fn()}
        start={{ mode: '2d', current: { view: 'Review', live: true, root: path, path, line: 1, depth: 1 } }}
      />
    </IndexRevision.Provider>
  );
  const panel = render(show(initial));
  await screen.findByText('Stop feed');
  await screen.findByTitle('Manage live agent feed');
  function removeFiles() {
    const empty = { ...initial, entry: null, summary: { ...initial.summary, files: 0, updated: 2 } };
    continueWorkspace(initial, empty);
    panel.rerender(show(empty));
  }
  async function issue() {
    let finish!: () => void;
    const approval = new Promise<void>((resolve) => {
      finish = resolve;
    });
    checkGeneration.mockClear().mockReturnValueOnce(approval);
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Writer' } });
    fireEvent.change(screen.getByLabelText('Advisory plans'), { target: { value: 'submit' } });
    click('Issue token');
    await waitFor(() => expect(checkGeneration).toHaveBeenCalledOnce());
    return () => act(async () => finish());
  }
  return { issue, post, request, removeFiles, query };
}

it('stops and erases immediately during approval and ignores the late grant reply', async () => {
  const { issue, request, post } = await setup();
  click('Pause display');
  click('Clear feed');
  const finish = await issue();
  click('Stop and erase feed');
  await screen.findByText('Feed stopped and erased.');
  expect(request).toHaveBeenCalledWith({ kind: 'clear', workspace: 'shop' });
  await finish();
  expect(await action({ kind: 'snapshot' })).toMatchObject({
    endpoint: undefined,
    agents: [],
    events: [],
    total: 0,
  });
  expect(screen.queryByText('Checked prices')).toBeNull();
  expect(screen.queryByLabelText('Agent token')).toBeNull();
  expect(screen.getByText('Start local feed')).toBeEnabled();
  await expect(post({ action: 'plans' }, 'coordinate')).rejects.toThrow();
});

it('reports failed erasure, recovers the pending credential and allows a retry', async () => {
  const { request, issue } = await setup();
  click('Clear feed');
  const finish = await issue();
  request.mockRejectedValueOnce(new Error('Clear failed'));
  click('Stop and erase feed');
  expect(await screen.findByRole('alert')).toHaveTextContent('Clear failed');
  await finish();
  expect(await screen.findByLabelText('Agent token')).toHaveAttribute('type', 'password');
  click('Stop and erase feed');
  await screen.findByText('Feed stopped and erased.');
  expect(screen.queryByLabelText('Agent token')).toBeNull();
});

it('can withdraw, revoke and stop after automatic indexing removes the last file', async () => {
  const { removeFiles } = await setup();
  removeFiles();
  expect(screen.getByText('0 files')).toBeVisible();
  expect(screen.getByText('Stop feed')).toBeVisible();
  await openActivity();
  manage();
  fireEvent.click(await screen.findByLabelText(/Stop sharing .*price\.ts/));
  await waitFor(() => expect(screen.getAllByText('Stop sharing')).toHaveLength(1));
  fireEvent.click(screen.getByLabelText('Revoke Reader'));
  await screen.findByText(/Revoked/);
  click('Stop feed');
  await screen.findByText('Start local feed');
  expect((await action({ kind: 'snapshot' })).endpoint).toBeUndefined();
});

it('keeps an undismissed token across navigation and revocation of another actor', async () => {
  const { issue } = await setup();
  const finish = await issue();
  await openActivity();
  await finish();
  manage();
  const token = (await screen.findByLabelText('Agent token')) as HTMLInputElement;
  const value = token.value;
  expect(value).toHaveLength(64);
  fireEvent.click(screen.getByLabelText('Revoke Reader'));
  await screen.findByText(/Revoked/);
  expect(screen.getByLabelText('Agent token')).toHaveValue(value);
  click('Reveal');
  await openActivity();
  manage();
  expect(await screen.findByLabelText('Agent token')).toHaveAttribute('type', 'password');
  expect(screen.getByLabelText('Agent token')).toHaveValue(value);
  fireEvent.click(screen.getByLabelText('Revoke Writer'));
  await waitFor(() => expect(screen.queryByLabelText('Agent token')).toBeNull());
});

it('identifies identical summaries by their citations and withdraws only the selected grant', async () => {
  const { post } = await setup();
  expect(screen.getByLabelText(/Stop sharing .*cart\.ts · L1/)).toBeEnabled();
  const withdraw = screen.getByLabelText(/Stop sharing .*price\.ts · L1/);
  expect(withdraw).toHaveAccessibleName(/Release policy with Reader .*price\.ts/);
  fireEvent.click(withdraw);
  await waitFor(() => expect(screen.getAllByText('Stop sharing')).toHaveLength(1));
  const response = await post({ action: 'decisions' }, 'coordinate');
  expect(await response.json()).toEqual({
    decisions: [
      {
        id: expect.any(String),
        summary: 'Release policy',
        refs: [{ path: 'cart.ts', line: 1 }],
      },
    ],
  });
  expect(screen.getByLabelText('Stop sharing Release policy with Reader')).toBeEnabled();
});

it('ignores a delayed Live jump after navigating to Activity', async () => {
  const { query } = await setup();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const read = query.getMockImplementation()!;
  query.mockImplementationOnce(async (q) => {
    await pending;
    return read(q);
  });
  click('price.ts · L1');
  expect(query).toHaveBeenCalledWith({ type: 'detail', path: 'price.ts' });
  await openActivity();
  await act(async () => finish());
  expect(screen.getByRole('main', { name: 'Review view' })).toBeVisible();
  expect(screen.getByText('Import log')).toBeVisible();
});

it('restores the review layout and focuses Stop when opened from expanded Auri', async () => {
  await setup();
  await openActivity();
  fireEvent.click(screen.getByLabelText('Auri'));
  fireEvent.click(screen.getByTitle('Expand Auri'));
  expect(screen.getByRole('complementary', { name: 'Auri' })).toHaveClass('expanded');
  manage();
  expect(await screen.findByText('Stop feed')).toHaveFocus();
  expect(screen.getByRole('complementary', { name: 'Auri' })).not.toHaveClass('expanded');
});

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Live } from '../renderer/activity/Live';
import type { FeedRequest, FeedSnapshot } from '../shared/live';

afterEach(() => {
  vi.unstubAllGlobals();
});

function mount() {
  const memory = {
    id: 'selected',
    title: 'Preserve public API',
    note: 'Check version first. PRIVATE',
    refs: [{ path: 'cart.ts', line: 4, state: 'current' }],
  };
  const query = vi.fn(async () => [
    memory,
    { ...memory, id: 'old', title: 'Old decision', refs: [{ ...memory.refs[0], state: 'changed' }] },
  ]);
  const state: FeedSnapshot = {
    endpoint: 'http://127.0.0.1:2020/v1/events',
    expires: Date.now() + 60000,
    total: 0,
    dropped: 0,
    events: [],
    agents: [],
    coordination: {
      baseRevision: 'r1',
      plans: [
        {
          actor: 'Alpha',
          intent: '<em>Checkout</em>',
          paths: ['app.ts', 'cart.ts'],
          id: '1',
          baseRevision: 'r1',
          expires: Date.now() + 300000,
        },
        {
          actor: 'Beta',
          intent: 'Tax',
          paths: ['cart.ts'],
          id: '2',
          baseRevision: 'r1',
          expires: Date.now() + 300000,
        },
      ],
      overlaps: [{ path: 'cart.ts', actors: ['Alpha', 'Beta'] }],
      dependencies: [{ from: 'app.ts', to: 'cart.ts' }],
      partial: false,
    },
  };
  const request = vi.fn(async (req: FeedRequest): Promise<FeedSnapshot> => {
    if (req.kind === 'issue') {
      state.agents = [
        { actor: req.actor, count: 0, enabled: true, plans: req.plans, decisions: req.decisions },
      ];
      return { ...state, credential: { actor: req.actor, token: 'hidden' } };
    }
    if (req.kind === 'unshare') state.agents = [];
    return { ...state };
  });
  let change!: (id: string) => void;
  const onChange = (listener: (id: string) => void) => {
    change = listener;
    return () => {};
  };
  vi.stubGlobal('yggdrasil', { feed: { request, onChange }, query });
  render(<Live id="checkout" replay={vi.fn()} go={vi.fn()} />);
  return { query, request, state, notify: () => change('checkout') };
}

it('leaves access off and renders advisory warnings separately from replayable events', async () => {
  const { query, request } = mount();
  expect(await screen.findByRole('alert')).toHaveTextContent('Write overlap · cart.ts · Alpha, Beta');
  expect(screen.getByText('Possible dependency conflict')).toBeInTheDocument();
  expect(screen.getByText(/<em>Checkout<\/em>/)).toBeInTheDocument();
  expect(screen.getByText('Replay snapshot')).toBeDisabled();
  expect(screen.getByLabelText('Advisory plans', { selector: 'select' })).toHaveValue('');
  fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Events' } });
  fireEvent.click(screen.getByText('Issue token'));
  await screen.findByLabelText('Agent token');
  expect(query).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledWith({ workspace: 'checkout', kind: 'issue', actor: 'Events' });
});

it('requires a reviewed summary and citations, resets permissions, and withdraws one grant', async () => {
  const { query, request } = mount();
  fireEvent.change(await screen.findByLabelText('Agent name'), { target: { value: 'Reviewer2' } });
  fireEvent.change(screen.getByLabelText('Advisory plans', { selector: 'select' }), {
    target: { value: 'view' },
  });
  fireEvent.click(screen.getByText('Review repository memory'));
  const select = await screen.findByLabelText('Saved memory');
  expect(query).toHaveBeenCalledWith({ workspace: 'checkout', type: 'recall', action: 'list' });
  expect(screen.queryByText('Old decision')).toBeNull();
  fireEvent.change(select, { target: { value: 'selected' } });
  expect(screen.getByText('Issue token')).toBeDisabled();
  expect(screen.getByText('cart.ts · L4')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Summary to share'), { target: { value: 'Invented' } });
  expect(screen.getByText('Add decision')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Summary to share'), { target: { value: 'Check version first.' } });
  fireEvent.click(screen.getByText('Add decision'));
  expect(screen.queryByText(/PRIVATE/)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Issue token and share with Reviewer2'));
  await screen.findByLabelText('Agent token');
  expect(request).toHaveBeenCalledWith({
    workspace: 'checkout',
    kind: 'issue',
    actor: 'Reviewer2',
    plans: 'view',
    decisions: [{ id: 'selected', summary: 'Check version first.', refs: [{ path: 'cart.ts', line: 4 }] }],
  });
  fireEvent.click(screen.getByText('Dismiss token'));
  expect(screen.getByLabelText('Advisory plans', { selector: 'select' })).toHaveValue('');
  expect(screen.queryByLabelText('Saved memory')).toBeNull();
  fireEvent.click(screen.getByText('Stop sharing'));
  await waitFor(() => expect(screen.queryByText('Stop sharing')).toBeNull());
  expect(request).toHaveBeenCalledWith({
    workspace: 'checkout',
    kind: 'unshare',
    actor: 'Reviewer2',
    id: 'selected',
  });
});

it('refreshes a feed that expires while a token grant is being checked', async () => {
  const { state, request, notify } = mount();
  fireEvent.change(await screen.findByLabelText('Agent name'), { target: { value: 'Writer' } });
  fireEvent.change(screen.getByLabelText('Advisory plans', { selector: 'select' }), {
    target: { value: 'submit' },
  });
  let reject!: (error: Error) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  fireEvent.click(screen.getByText('Issue token'));
  await act(async () => {
    state.endpoint = undefined;
    state.coordination = undefined;
    notify();
    notify();
    reject(new Error('Feed expired.'));
  });
  expect(screen.getByText('Start local feed')).toBeEnabled();
  expect(screen.queryByText('Write overlap')).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

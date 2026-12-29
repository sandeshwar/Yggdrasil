import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuriDock, useAuri } from '../renderer/assistant/Dock';
import { clearRecording, transferRecording, useRecording } from '../renderer/assistant/recording';
import { continueWorkspace } from '../renderer/session';
import { IndexRevision } from '../renderer/ui';
import type { Answer, AssistantBridge } from '../shared/assistant';
import type { Detail, Query, Workspace } from '../shared/platform';

const pin = { path: 'cart.ts', line: 47 };
const selection = { path: 'order.ts', line: 2 };
const detail: Detail = {
  path: pin.path,
  language: 'TypeScript',
  lines: 90,
  bytes: 500,
  imports: [],
  dependents: [],
  symbols: [{ name: 'total', kind: 'function', line: pin.line }],
};
function snapshot(updated: number): Workspace {
  return {
    id: 'shop',
    name: 'Shop',
    location: 'repo',
    entry: pin.path,
    summary: { updated, files: 2, edges: 0, skipped: 0, symbols: 1, languages: [] },
  };
}
function Editor({ workspace, review }: { workspace: Workspace; review?: boolean }) {
  const state = useAuri(
    selection,
    review ? { ...pin, comparison: { base: 'a'.repeat(40), head: 'b'.repeat(40) } } : pin,
    workspace,
  );
  const recording = useRecording(workspace);
  return (
    <IndexRevision.Provider value={workspace.summary.updated}>
      <AuriDock state={state} workspace={workspace} go={vi.fn()} refresh={vi.fn()} stackText="" />
      <output aria-label="Activity count">{recording?.events.length ?? 0}</output>
    </IndexRevision.Provider>
  );
}

const send = () => screen.getByLabelText('Send to model');
const compose = (value: string) => fireEvent.change(screen.getByLabelText('Ask Auri'), { target: { value } });
async function openChat(options?: {
  graph?: boolean;
  diff?: boolean;
  matches?: boolean;
  incomplete?: boolean;
}) {
  const load = vi.fn(async (path: string): Promise<Detail> => ({ ...detail, path }));
  const ask = vi.fn<AssistantBridge['ask']>().mockResolvedValue({ answer: 'First reply', findings: [] });
  const query = vi.fn(async (q: Query) => {
    if (q.type === 'detail') return load(q.path);
    if (q.type === 'inspect')
      return { issues: [], duplicates: [], cycle: [], tests: [], direct: 0, reachable: 0, filesChecked: 0 };
    if (q.type === 'knowledge') return { nodes: [], edges: [], steps: [], truncated: options?.graph };
    if (q.type === 'review')
      return {
        patch: {
          matchesWorkspace: options?.matches,
          truncated: options?.diff,
          rows: [{ type: 'add', text: 'previousTotal' }],
        },
      };
    if (q.type === 'investigate') return { terms: ['marzipan'], matches: [], partial: options?.incomplete };
    if (q.type === 'source') return ['return 42;'];
  });
  vi.stubGlobal('yggdrasil', {
    query,
    assistant: {
      ask,
      lastEdit: async () => undefined,
      cancel: vi.fn(),
      loadConnection: async () => ({
        connection: { model: 'test', endpoint: 'http://localhost:11434/v1/chat/completions', key: '' },
        warning: '',
      }),
    },
  });
  let workspace = snapshot(1);
  const view = render(<Editor workspace={workspace} review={options?.matches !== undefined} />);
  await screen.findByLabelText('Ask Auri', {}, { timeout: 14000 });
  compose('Explain this line');
  await waitFor(() => expect(send()).toBeEnabled());
  function update() {
    const next = snapshot(workspace.summary.updated + 1);
    continueWorkspace(workspace, next);
    workspace = next;
    view.rerender(<Editor workspace={workspace} review={options?.matches !== undefined} />);
    return workspace;
  }
  return { ...view, ask, load, query, update };
}
afterEach(() => vi.unstubAllGlobals());

it('keeps drafts editable but cannot send or preview old details during a reload or after rejection', async () => {
  const { ask, load, query, update, container } = await openChat();
  let resolve!: (value: Detail) => void;
  const pending = new Promise<Detail>((done) => {
    resolve = done;
  });
  load.mockReturnValueOnce(pending);
  update();
  await waitFor(() => expect(query.mock.calls.filter(([q]) => q.type === 'knowledge')).toHaveLength(2));
  await screen.findByText('0 direct · 0 flagged');
  compose('Updated draft');
  expect(send()).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('Ask Auri'), { key: 'Enter' });
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Preview request'));
  expect(container.querySelector('.auri-preview pre')).not.toHaveTextContent('total');
  fireEvent.click(screen.getByLabelText('Close preview'));
  const renamed = { ...detail, symbols: [{ ...detail.symbols[0], name: 'subtotal' }] };
  await act(async () => resolve(renamed));
  await waitFor(() => expect(send()).toBeEnabled());
  fireEvent.click(send());
  await screen.findByText('First reply');
  expect(ask.mock.calls[0][0].prompt).toBe('Updated draft');
  expect(JSON.parse(ask.mock.calls[0][0].evidence).definitions).toEqual(renamed.symbols);

  load.mockRejectedValueOnce(new Error('File removed'));
  compose('Keep this draft');
  update();
  await screen.findByText(/Pinned file unavailable/);
  await screen.findByText('0 direct · 0 flagged');
  expect(screen.getByLabelText('Ask Auri')).toHaveValue('Keep this draft');
  expect(send()).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('Ask Auri'), { key: 'Enter' });
  expect(ask).toHaveBeenCalledOnce();
});

it('preserves replies and late Activity events across revisions and repinning', async () => {
  const { ask, update, rerender } = await openChat();
  fireEvent.click(send());
  await screen.findByText('First reply');
  update();
  compose('Second question');
  await waitFor(() => expect(send()).toBeEnabled());
  let finish!: (answer: Answer) => void;
  ask.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(send());
  const current = update();
  await act(async () => finish({ answer: 'Late reply', findings: [] }));
  expect(screen.getByLabelText('Activity count')).toHaveTextContent('2');
  fireEvent.click(screen.getByText('Use selection'));
  await screen.findByTitle('Open order.ts at line 2');
  await screen.findByText('Late reply');
  expect(screen.getByText('First reply')).toBeInTheDocument();
  expect(screen.getByLabelText('Previous answer')).not.toBeChecked();

  const refreshed = snapshot(4);
  transferRecording(current, refreshed);
  rerender(<Editor key="manual" workspace={refreshed} />);
  await screen.findByLabelText('Ask Auri');
  expect(screen.queryByLabelText('Previous answer')).toBeNull();
  expect(screen.getByLabelText('Activity count')).toHaveTextContent('2');
  rerender(<Editor key="reopened" workspace={snapshot(5)} />);
  await screen.findByLabelText('Ask Auri');
  expect(screen.queryByText('First reply')).toBeNull();
  expect(screen.getByLabelText('Activity count')).toHaveTextContent('0');
});

it('keeps a completed reply after a save and clears the thread and Activity independently', async () => {
  const { update } = await openChat();
  fireEvent.click(send());
  await screen.findByText('First reply');
  const current = update();
  fireEvent.click(screen.getByText('Use selection'));
  await screen.findByTitle('Open order.ts at line 2');
  await screen.findByText('First reply');
  expect(screen.getByLabelText('Previous answer')).not.toBeChecked();
  fireEvent.click(screen.getByText('New chat'));
  fireEvent.click(screen.getByText('Start new chat'));
  expect(screen.queryByText('First reply')).toBeNull();
  expect(screen.queryByLabelText('Previous answer')).toBeNull();
  expect(screen.getByLabelText('Activity count')).toHaveTextContent('1');
  act(() => clearRecording(current));
  expect(screen.getByLabelText('Activity count')).toHaveTextContent('0');
});

it('previews and sends the pinned line without graph evidence, independently of the excerpt range', async () => {
  const { ask, container } = await openChat();
  fireEvent.click(screen.getByLabelText('Remove Graph and checks'));
  fireEvent.click(screen.getByText('Preview request'));
  const preview = JSON.parse(container.querySelector('.auri-preview pre')!.textContent!);
  expect(preview).toMatchObject({ pinnedLine: 47, startLine: 1, evidence: {}, excerpt: '' });
  fireEvent.click(screen.getByLabelText('Close preview'));
  fireEvent.click(send());
  await screen.findByText('First reply');
  expect(ask.mock.calls[0][0]).toMatchObject({ pinnedLine: 47, start: 1, evidence: '{}', excerpt: '' });

  fireEvent.click(screen.getByText('Context'));
  fireEvent.click(screen.getByLabelText('Source excerpt'));
  fireEvent.change(screen.getByLabelText('First line'), { target: { value: '38' } });
  compose('Review this excerpt');
  await waitFor(() => expect(send()).toBeEnabled());
  fireEvent.click(send());
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  expect(ask.mock.calls[1][0]).toMatchObject({ pinnedLine: 47, start: 38, excerpt: 'return 42;' });
});

it.each(['before', 'after'])(
  'expires the edit but retains the reply when reindexed %s the provider reply',
  async (order) => {
    const { ask, update } = await openChat();
    let finish!: (answer: Answer) => void;
    ask.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(send());
    if (order === 'before') update();
    await act(async () =>
      finish({
        answer: 'Suggested change',
        findings: [],
        suggestion: {
          id: 'price',
          path: pin.path,
          reason: 'Update amount',
          diff: { rows: [], additions: 1, deletions: 1, truncated: false },
        },
      }),
    );
    const apply = await screen.findByText('Apply edit…');
    if (order === 'after') {
      expect(apply).toBeEnabled();
      update();
    }
    expect(apply).toBeDisabled();
    expect(screen.getByText(/Review the current source and ask again/)).toBeVisible();
    expect(screen.getByText('Suggested change')).toBeInTheDocument();
  },
);

function selectDiff() {
  fireEvent.click(screen.getByText('Context'));
  fireEvent.click(screen.getByLabelText('Git diff'));
  fireEvent.click(screen.getByText('Context'));
}
function previewEvidence(container: HTMLElement) {
  fireEvent.click(screen.getByText('Preview request'));
  const { evidence } = JSON.parse(container.querySelector('.auri-preview pre')!.textContent!);
  fireEvent.click(screen.getByLabelText('Close preview'));
  return evidence;
}
it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])('keeps graph partial=%s and diff partial=%s in preview and request', async (graph, diff) => {
  const { container, ask } = await openChat({ graph, diff, matches: true });
  selectDiff();
  await waitFor(() => expect(send()).toBeEnabled());
  const evidence = previewEvidence(container);
  expect(evidence).toMatchObject({
    graphPartial: graph,
    diffPartial: diff,
    partial: graph || diff,
    changedLines: [{ text: 'previousTotal' }],
  });
  fireEvent.click(send());
  await screen.findByText('First reply');
  expect(JSON.parse(ask.mock.calls[0][0].evidence)).toEqual(evidence);
});

it('withholds an outdated Git diff after refresh until the user removes it or reviews again', async () => {
  const options = { matches: true };
  const { container, update, ask } = await openChat(options);
  selectDiff();
  await waitFor(() => expect(send()).toBeEnabled());
  update();
  await waitFor(() => expect(send()).toBeEnabled());
  expect(previewEvidence(container).changedLines).toHaveLength(1);
  options.matches = false;
  update();
  await screen.findByText(/Git diff no longer matches/);
  expect(send()).toBeDisabled();
  expect(previewEvidence(container).changedLines).toBeUndefined();
  fireEvent.keyDown(screen.getByLabelText('Ask Auri'), { key: 'Enter' });
  expect(ask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Remove Git diff'));
  expect(send()).toBeEnabled();
  fireEvent.click(send());
  await screen.findByText('First reply');
  expect(JSON.parse(ask.mock.calls[0][0].evidence).changedLines).toBeUndefined();
});

it.each([true, false])('qualifies empty investigations only for incomplete=%s', async (incomplete) => {
  await openChat({ incomplete });
  fireEvent.click(screen.getByText('Investigate a feature'));
  const field = screen.getByLabelText('Feature or question');
  fireEvent.change(field, { target: { value: 'marzipan' } });
  fireEvent.submit(field.closest('form')!);
  await screen.findByText(
    incomplete ? /Search was incomplete.*Refresh the index/ : /No matches for marzipan/,
  );
  if (incomplete) expect(screen.queryByText(/No matches for/)).toBeNull();
});

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantBridge } from '../shared/assistant';
import type { Diagnosis, LabBridge } from '../shared/diagnosis';
import type { IndexStatus, Workspace } from '../shared/platform';
import { DiagnosisPanel } from '../renderer/assistant/Diagnosis';

const workspace: Workspace = {
  id: 'shop',
  name: 'Shop',
  location: 'repo',
  entry: 'cart.ts',
  summary: { files: 2, symbols: 1, edges: 1, skipped: 0, updated: 1, languages: [] },
};
const primary = { alias: 'r0', name: 'Shop', files: 2 };
const library = { alias: 'r1', name: 'Library', files: 3 };
const initial = 'export const price = 3';
const updated = 'export const price = 4';
const query = { repo: 'r1', path: 'price.ts', line: 1 };
const allow = () => screen.getByLabelText('Allow edits', { exact: true });
const draft = () => screen.getByLabelText('Local revision for r1/price.ts');
const scroll = ['scrollIntoView', 'scrollTo'] as const;
const original = scroll.map((key) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
beforeEach(() => {
  for (const key of scroll)
    Object.defineProperty(HTMLElement.prototype, key, { value: vi.fn(), configurable: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  scroll.forEach((key, i) => {
    if (original[i]) Object.defineProperty(HTMLElement.prototype, key, original[i]!);
    else Reflect.deleteProperty(HTMLElement.prototype, key);
  });
});

async function panel(previewTarget = query) {
  let notify!: (event: IndexStatus) => void;
  const unsubscribe = vi.fn();
  vi.stubGlobal('yggdrasil', {
    monitor: {
      subscribe: (listener: typeof notify) => {
        notify = listener;
        return unsubscribe;
      },
    },
  });
  const lab = {
    list: vi.fn<LabBridge['list']>(async () => [primary, library]),
    source: vi.fn<LabBridge['source']>(async () => [initial]),
    cancel: vi.fn(),
    diagnose: vi.fn<LabBridge['diagnose']>(),
    link: vi.fn(),
    unlink: vi.fn(),
    search: vi.fn(),
    verify: vi.fn<LabBridge['verify']>(),
    checkProject: vi.fn<LabBridge['checkProject']>(),
  } satisfies LabBridge;
  const bridge = {
    loadConnection: vi.fn(),
    saveConnection: vi.fn(),
    listModels: vi.fn(),
    chatGPT: vi.fn(),
    disconnectChatGPT: vi.fn(),
    cancel: vi.fn(),
    ask: vi.fn(),
    apply: vi.fn(),
    undo: vi.fn(),
    lastEdit: vi.fn(),
    inquire: vi.fn(),
  } satisfies AssistantBridge;
  const result = render(
    <DiagnosisPanel
      workspace={workspace}
      initial={{ question: 'Price?', samples: [] }}
      previewTarget={previewTarget}
      lab={lab}
      bridge={bridge}
      connection={{ endpoint: 'http://localhost', model: 'local', key: '' }}
      settings={null}
      path="cart.ts"
      line={1}
      back={vi.fn()}
      refresh={vi.fn()}
    />,
  );
  await screen.findByText('Add excerpt', {}, { timeout: 6000 });
  const update = (alias = 'r1', total = 1, id = workspace.id) =>
    act(async () => {
      notify({ id, enabled: true, limited: false, watching: 2, linked: { alias, total } });
    });
  return { lab, bridge, update, unsubscribe, unmount: result.unmount };
}
function selectDraft() {
  fireEvent.click(allow());
  fireEvent.click(screen.getByText('Add excerpt'));
  fireEvent.change(draft(), { target: { value: 'manual draft' } });
}

async function projectPanel() {
  const { lab, bridge } = await panel({ ...query, repo: 'r0' });
  fireEvent.click(allow());
  fireEvent.click(screen.getByText('Add excerpt'));
  lab.diagnose.mockResolvedValue({
    summary: 'Pricing mismatch',
    checks: [],
    evidence: [],
    plan: { id: 'price', changes: [] },
  });
  lab.verify.mockResolvedValue({
    before: { status: 'failed', message: 'Bug reproduced', diagnostics: [] },
    after: { status: 'passed', message: 'Fixed', diagnostics: [] },
  });
  fireEvent.click(screen.getByText('Ask for diagnosis'));
  fireEvent.click(await screen.findByText('Run isolated check'));
  fireEvent.click(await screen.findByText('Run project tests in Docker'));
  fireEvent.change(screen.getByLabelText('Local Docker image'), { target: { value: 'node:24' } });
  const apply = screen.getByText('Apply verified changes…');
  const check = () =>
    act(async () => {
      fireEvent.click(screen.getByText('Review project checks…'));
    });
  return { lab, bridge, check, apply };
}

it('keeps Apply enabled after project preflight errors and declined confirmation', async () => {
  const { lab, check, apply } = await projectPanel();
  lab.checkProject.mockRejectedValueOnce(new Error('Docker unavailable.')).mockResolvedValueOnce(null);
  await check();
  expect(screen.getByRole('alert')).toHaveTextContent('Docker unavailable.');
  expect(apply).toBeEnabled();
  await check();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(apply).toBeEnabled();
});

it('blocks Apply after an interrupted project check until a passing rerun', async () => {
  const { lab, bridge, check, apply } = await projectPanel();
  const passed = { status: 'passed' as const, code: 0, truncated: false, output: 'ok' };
  const result = { image: 'fixture', suite: 'node' as const, count: 1, before: passed, after: passed };
  lab.checkProject
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce({ interrupted: 'Project check exceeded the log limit.' })
    .mockRejectedValueOnce(new Error('Docker unavailable.'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(result);

  await check();
  expect(screen.getByText(/Proposal · passed/)).toBeInTheDocument();
  await check();
  expect(screen.getByRole('alert')).toHaveTextContent(/log limit/);
  expect(screen.queryByText(/Proposal · passed/)).toBeNull();
  expect(apply).toBeDisabled();
  await check();
  expect(screen.getByRole('alert')).toHaveTextContent('Docker unavailable.');
  expect(apply).toBeDisabled();
  await check();
  expect(screen.getByText(/rerun it or revise the proposal/i)).toBeVisible();
  expect(apply).toBeDisabled();
  fireEvent.click(apply);
  expect(bridge.apply).not.toHaveBeenCalled();
  await check();
  expect(apply).toBeEnabled();
  expect(screen.queryByText(/rerun it or revise the proposal/i)).toBeNull();
});

describe('Auri linked source updates', () => {
  it('refreshes the matching preview, preserves an unsaved range and clears edit permission only on changed text', async () => {
    const { lab, bridge, update, unmount, unsubscribe } = await panel();
    fireEvent.click(allow());
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '8' } });
    await update('r1', 1, 'another');
    expect(lab.list).toHaveBeenCalledTimes(1);
    lab.list.mockResolvedValue([primary, { ...library, files: 7 }]);
    await update('r2', 0);
    expect(screen.getByText('7 files')).toBeInTheDocument();
    expect(lab.source).toHaveBeenCalledTimes(1);
    await update();
    expect(allow()).toBeChecked();
    lab.source.mockResolvedValue([updated]);
    await update();
    expect(lab.source).toHaveBeenLastCalledWith('shop', 'r1', 'price.ts', 1, 60);
    expect(screen.getByLabelText('Start')).toHaveValue(8);
    expect(screen.getByText(/The linked preview changed/)).toBeInTheDocument();
    expect(allow()).not.toBeChecked();
    expect(screen.getByText('Add excerpt')).toBeDisabled();
    expect(lab.diagnose).not.toHaveBeenCalled();
    expect(lab.cancel).not.toHaveBeenCalled();
    expect(bridge.apply).not.toHaveBeenCalled();
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  }, 10000);

  it('displays the selected read-only text alongside the changed source when comparing', async () => {
    const { lab, update } = await panel();
    fireEvent.click(screen.getByText('Add excerpt'));
    lab.source.mockResolvedValue([updated]);
    await update();
    fireEvent.click(screen.getByText('Compare current lines'));
    await screen.findByText('Current source');
    expect(screen.getByText(/Selected excerpt ·/).closest('details')).toHaveAttribute('open');
    expect(screen.getByText(/price = 3/, { selector: 'details[open] pre' })).toBeVisible();
    expect(screen.getByText(/price = 4/, { selector: '.lab-preview pre' })).toBeVisible();
    expect(allow()).not.toBeChecked();
  });

  it('keeps chosen text and manual revisions until the user compares and explicitly updates the selection', async () => {
    const { lab, update } = await panel();
    selectDraft();
    await update('r2');
    expect(screen.queryByText(/Linked source may have changed/)).toBeNull();
    lab.source.mockResolvedValue([updated]);
    await update();
    expect(screen.getByText(/Linked source may have changed/)).toBeInTheDocument();
    expect(lab.source).toHaveBeenCalledTimes(1);
    expect(draft()).toHaveValue('manual draft');
    expect(screen.getByLabelText('Allow edits in r1/price.ts')).toBeChecked();
    fireEvent.click(screen.getByText('Compare current lines'));
    await screen.findByText(/current range differs/);
    expect(lab.source).toHaveBeenLastCalledWith('shop', 'r1', 'price.ts', 1, 1);
    expect(allow()).not.toBeChecked();
    expect(draft()).toHaveValue('manual draft');
    fireEvent.click(allow());
    fireEvent.click(screen.getByText('Replace excerpt'));
    expect(screen.queryByText(/Linked source may have changed/)).toBeNull();
    expect(draft()).toHaveValue('manual draft');
    expect(lab.diagnose).not.toHaveBeenCalled();
  });

  it('ignores obsolete reads and disables stale preview use after external unlink', async () => {
    const { lab, update } = await panel();
    let finish!: (value: string[]) => void;
    let older!: (value: (typeof library)[]) => void;
    lab.source.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    lab.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          older = resolve;
        }),
    );
    await update();
    expect(screen.getByText('Add excerpt')).toBeDisabled();
    lab.source.mockRejectedValue(new Error('unlinked'));
    lab.list.mockResolvedValue([primary]);
    await update('r1', 0);
    await act(async () => {
      finish([updated]);
      older([primary, library]);
    });
    expect(screen.queryByText('Library')).toBeNull();
    expect(screen.getByText(/Linked preview unavailable/)).toBeInTheDocument();
    expect(screen.getByText('Add excerpt')).toBeDisabled();
    expect(allow()).toBeDisabled();
    expect(lab.cancel).not.toHaveBeenCalled();
  });

  it('does not interrupt active user work and keeps linked metadata out of the diagnosis request', async () => {
    const { lab, bridge, update } = await panel();
    selectDraft();
    let finish!: (value: Diagnosis) => void;
    lab.diagnose.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByText('Ask for diagnosis'));
    await update();
    expect(lab.cancel).not.toHaveBeenCalled();
    expect(bridge.cancel).not.toHaveBeenCalled();
    expect(lab.diagnose).toHaveBeenCalledOnce();
    expect(lab.diagnose.mock.calls[0][0].files).toEqual([
      { repo: 'r1', path: 'price.ts', start: 1, text: initial, editable: true },
    ]);
    await act(async () => finish({ summary: 'Reviewed the original.', evidence: [], checks: [] }));
    expect(screen.getByText('Reviewed the original.')).toBeInTheDocument();
    expect(screen.getByText(/Revise the investigation to compare/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Revise investigation'));
    expect(draft()).toHaveValue('manual draft');
    expect(bridge.apply).not.toHaveBeenCalled();
  });
});

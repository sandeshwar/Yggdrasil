import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantBridge } from '../shared/assistant';
import type { Diagnosis, LabBridge } from '../shared/diagnosis';
import type { IndexStatus, Workspace } from '../shared/platform';
import type { RepoInfo } from '../shared/repositories';
import { diagnosisEditor, type Editor } from '../renderer/assistant/diagnosisEditor';
import { DiagnosisPanel } from '../renderer/assistant/Diagnosis';
import { useRecording } from '../renderer/assistant/recording';

const workspace: Workspace = {
  id: 'shop',
  name: 'Shop',
  location: 'repo',
  entry: 'cart.ts',
  summary: { files: 2, symbols: 1, edges: 1, skipped: 0, updated: 1, languages: [] },
};
const primary = { alias: 'r0', name: 'Shop', files: 2 };
const library = {
  alias: 'r1',
  name: 'Library',
  files: 3,
  packageName: 'prices',
  entry: 'price.js',
  verificationEntry: 'price.js',
};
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

async function panel(previewTarget = query, source = initial) {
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
    source: vi.fn<LabBridge['source']>(async () => source.split('\n')),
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
  const project = { ...workspace };
  const view = (current: Workspace, endpoint = 'http://localhost') => (
    <DiagnosisPanel
      workspace={current}
      initial={{ question: 'Price?', samples: [] }}
      previewTarget={previewTarget}
      lab={lab}
      bridge={bridge}
      connection={{ endpoint, model: 'local', key: '' }}
      settings={null}
      path="cart.ts"
      line={1}
      back={vi.fn()}
      refresh={vi.fn()}
    />
  );
  const result = render(view(project));
  const refreshPrimary = (updated: number, endpoint?: string) =>
    act(async () => {
      result.rerender(view({ ...project, summary: { ...project.summary, updated } }, endpoint));
    });
  await screen.findByText('Add excerpt', {}, { timeout: 6000 });
  const update = (alias = 'r1', total = 1, id = workspace.id) =>
    act(async () => {
      notify({ id, enabled: true, limited: false, watching: 2, linked: { alias, total } });
    });
  return { project, lab, bridge, update, refreshPrimary, unsubscribe, unmount: result.unmount };
}
function selectDraft() {
  fireEvent.click(allow());
  fireEvent.click(screen.getByText('Add excerpt'));
  fireEvent.change(draft(), { target: { value: 'manual draft' } });
}

it('records a rejected local revision without attributing it to a model', async () => {
  const { project, lab } = await panel();
  const events = renderHook(() => useRecording(project));
  selectDraft();
  fireEvent.change(draft(), { target: { value: '' } });
  lab.diagnose.mockResolvedValue({
    summary: 'No model contacted.',
    notice: 'No edits staged.',
    evidence: [],
    checks: [],
  });
  fireEvent.click(screen.getByText('Review local changes (1)'));
  await screen.findByText('No edits staged.');
  expect(lab.diagnose.mock.calls[0][0].connection).toBeUndefined();
  expect(events.result.current?.events).toMatchObject([
    { summary: 'Could not stage local changes', outcome: 'failed' },
  ]);
});

async function projectPanel() {
  const { lab, bridge, refreshPrimary, update } = await panel({ ...query, repo: 'r0' });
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
  return { lab, bridge, check, apply, refreshPrimary, update };
}

it('expires a passing verdict on a new primary revision without disrupting an idle refresh', async () => {
  const { apply, refreshPrimary } = await projectPanel();
  await refreshPrimary(1);
  expect(apply).toBeEnabled();
  await refreshPrimary(2);
  expect(apply).toBeDisabled();
  expect(screen.getByText('Run isolated check')).toBeDisabled();
  expect(screen.queryByText(/The check reproduced the bug/)).toBeNull();
});

it('expires a primary verdict when a linked package mapping changes, even outside the selected files', async () => {
  const { lab, update, apply } = await projectPanel();
  lab.list.mockResolvedValueOnce([primary, { ...library, files: 4 }]);
  await update();
  expect(apply).toBeEnabled();
  // Navigation still suggests price.js after exports blocks the package root.
  lab.list.mockResolvedValueOnce([primary, { ...library, verificationEntry: undefined }]);
  await update();
  expect(apply).toBeDisabled();
  expect(screen.getByText('Run isolated check')).toBeDisabled();
  expect(screen.queryByText(/The check reproduced the bug/)).toBeNull();
});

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
  const result = {
    image: 'fixture',
    suite: 'node' as const,
    count: 1,
    excluded: 2,
    before: passed,
    after: passed,
  };
  lab.checkProject
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce({ interrupted: 'Project check exceeded the log limit.' })
    .mockRejectedValueOnce(new Error('Docker unavailable.'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(result);

  await check();
  expect(screen.getByText(/Proposal · passed/)).toBeInTheDocument();
  expect(screen.getByText(/Excluded indexed files or folders: 2/)).toBeInTheDocument();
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
    let older!: (value: RepoInfo[]) => void;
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

describe('diagnosis editor transitions', () => {
  it.each(['untouched', 'reverted', 'edited', 'matched by disk'])(
    'only carries an outstanding edit across same-range replacements (%s)',
    async (mode) => {
      const original = 'export function price(q) { return q * 2 }';
      const edit = original.replace('2', '4');
      const external = original.replace('2', '3');
      const { lab, refreshPrimary } = await panel({ ...query, repo: 'r0' }, original);
      const revision = () => screen.getByLabelText('Local revision for r0/price.ts');
      fireEvent.click(allow());
      fireEvent.click(screen.getByText('Add excerpt'));
      if (mode !== 'untouched') fireEvent.change(revision(), { target: { value: edit } });
      if (mode === 'reverted') {
        fireEvent.change(revision(), { target: { value: original } });
        expect(revision()).toBeVisible();
        expect(screen.getByText('Review local changes')).toBeDisabled();
      }

      async function replace(version: number, text: string) {
        lab.source.mockResolvedValue([text]);
        await refreshPrimary(version);
        fireEvent.click(screen.getByText('Compare current lines'));
        await screen.findByText('Current source');
        expect(allow()).not.toBeChecked();
        fireEvent.click(allow());
        fireEvent.click(screen.getByText('Replace excerpt'));
      }
      if (mode === 'matched by disk') {
        await replace(2, edit);
        expect(screen.getByText('Review local changes')).toBeDisabled();
      }
      await replace(3, external);
      if (mode === 'edited') {
        expect(revision()).toHaveValue(edit);
        lab.diagnose.mockResolvedValue({ summary: 'Review', evidence: [], checks: [] });
        fireEvent.click(screen.getByText('Review local changes (1)'));
        await screen.findByText('Revise investigation');
        expect(lab.diagnose.mock.lastCall?.[0]).toMatchObject({
          files: [{ text: external }],
          replacements: [{ index: 0, text: edit }],
        });
      } else {
        expect(revision()).toHaveValue(external);
        expect(screen.getByText('Review local changes')).toBeDisabled();
        expect(lab.diagnose).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['r0', 'r1'])('protects a handwritten %s revision when replacing the excerpt', async (repo) => {
    const { lab, update, refreshPrimary } = await panel({ ...query, repo });
    const revision = () => screen.getByLabelText('Local revision for ' + repo + '/price.ts');
    fireEvent.click(allow());
    fireEvent.click(screen.getByText('Add excerpt'));
    fireEvent.change(revision(), { target: { value: 'price = 400' } });
    await refreshPrimary(1);
    expect(screen.queryByText('Compare current lines')).toBeNull();
    lab.source.mockResolvedValue([updated]);
    if (repo === 'r0') await refreshPrimary(2);
    else await update();
    fireEvent.click(screen.getByText('Compare current lines'));
    await screen.findByText(/keeps your local revision/);
    fireEvent.click(allow());
    fireEvent.click(screen.getByText('Replace excerpt'));
    expect(revision()).toHaveValue('price = 400');
    expect(screen.queryByText('Compare current lines')).toBeNull();

    if (repo === 'r0') await refreshPrimary(3);
    else await update();
    fireEvent.click(screen.getByText('Compare current lines'));
    await screen.findByText('Current source');
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: 2 } });
    lab.source.mockResolvedValue(['another line']);
    fireEvent.click(screen.getByText('Reload'));
    const discard = await screen.findByLabelText(/Discard my local revision/);
    const replace = screen.getByText('Replace excerpt');
    expect(replace).toBeDisabled();
    fireEvent.click(discard);
    expect(replace).toBeEnabled();
    fireEvent.change(revision(), { target: { value: 'newer draft' } });
    expect(replace).toBeDisabled();
    expect(revision()).toHaveValue('newer draft');
    fireEvent.click(discard);
    fireEvent.click(allow());
    fireEvent.click(replace);
    expect(revision()).toHaveValue('another line');
  });

  it.each(['r0', 'r1'])(
    'ties baseline outcomes to the selected %s revision, including late replies',
    async (repo) => {
      const { lab, update, refreshPrimary } = await panel({ ...query, repo });
      fireEvent.click(screen.getByText('Add excerpt'));
      fireEvent.change(screen.getByLabelText('Regression probe'), { target: { value: 'assert(false)' } });
      const baseline: Diagnosis = {
        summary: '',
        evidence: [],
        checks: [],
        baseline: { status: 'failed', message: 'Original probe failed', diagnostics: [] },
      };
      lab.diagnose.mockResolvedValueOnce(baseline);
      fireEvent.click(screen.getByText('Test original locally'));
      await screen.findByText('Original probe failed');
      const refresh = (revision: number) => (repo === 'r0' ? refreshPrimary(revision) : update());
      await refresh(2);
      expect(screen.queryByText('Original probe failed')).toBeNull();
      let finish!: (data: Diagnosis) => void;
      lab.diagnose.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      fireEvent.click(screen.getByText('Test original locally'));
      await refresh(3);
      await act(async () => finish(baseline));
      expect(screen.queryByText('Original probe failed')).toBeNull();
    },
  );

  it('keeps test cases, generated output and the request limit across proposal reviews', async () => {
    const source = 'export function tax() { return 0 }\nexport function price(q) { return q * 2 }';
    const { lab, refreshPrimary } = await panel(query, source);
    const change = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const limit = 'Maximum model requests';
    const target = 'r1/price.ts/price';
    const revision = source.replace('q * 2', 'q * 4');
    const proposal = {
      path: 'r1/price.ts',
      revision,
      reason: 'price',
      diff: { rows: [], additions: 1, deletions: 1, truncated: false },
    };
    lab.diagnose.mockResolvedValue({
      summary: 'Price',
      evidence: [],
      checks: [],
      plan: { id: 'one', changes: [proposal] },
    });
    fireEvent.click(allow());
    fireEvent.click(screen.getByText('Add excerpt'));
    fireEvent.change(draft(), { target: { value: revision } });
    fireEvent.click(screen.getByText('Resolve with Auri'));
    fireEvent.click(screen.getByText('Generate regression tests'));
    change('Export to test', target);
    change('Arguments 1 · JSON array', '[4]');
    change('Expected 1', '16');
    fireEvent.click(screen.getByText('Add case'));
    change('Arguments 2 · JSON array', '[5]');
    change('Expected 2', '20');
    fireEvent.click(screen.getByLabelText('Keep a passing case private'));
    change('Private arguments · JSON array', '[0]');
    change('Private expected value', '0');
    change(limit, '1');
    fireEvent.click(screen.getByText('Generate test'));
    expect(screen.getByText('Download test')).toBeInTheDocument();

    for (const action of ['Revise investigation', 'Edit proposal locally']) {
      fireEvent.click(screen.getByText('Review local changes (1)'));
      const back = await screen.findByText(action);
      if (action === 'Revise investigation') {
        await refreshPrimary(2);
        expect(screen.getByText('Run isolated check')).toBeDisabled();
      }
      fireEvent.click(back);
      expect(screen.getByLabelText(limit)).toHaveValue('1');
      expect(screen.getByLabelText('Export to test')).toHaveValue(target);
      expect(screen.getByLabelText('Arguments 1 · JSON array')).toHaveValue('[4]');
      expect(screen.getByLabelText('Expected 1')).toHaveValue('16');
      expect(screen.getByLabelText('Arguments 2 · JSON array')).toHaveValue('[5]');
      expect(screen.getByLabelText('Expected 2')).toHaveValue('20');
      expect(screen.getByLabelText('Private arguments · JSON array')).toHaveValue('[0]');
      expect(screen.getByLabelText('Private expected value')).toHaveValue('0');
      expect(screen.getByText('Download test')).toBeInTheDocument();
      const spec = screen.getByText(/ok\(subject\(4\) === 16\)/);
      expect(spec).toHaveTextContent('ok(subject(5) === 20)');
      expect(spec).not.toHaveTextContent('subject(0)');
      expect(screen.getByLabelText('Regression probe')).toHaveValue('');
    }
    fireEvent.click(screen.getByText('Use regression probe and private check'));
    fireEvent.click(screen.getByText('Run repair loop'));
    fireEvent.click(await screen.findByText('Revise investigation'));
    const repair = lab.diagnose.mock.lastCall?.[0].repair;
    expect(repair?.attempts).toBe(1);
    expect(repair?.probe).toContain('assert(subject(4) === 16);');
    expect(repair?.probe).toContain('assert(subject(5) === 20);');
    expect(repair?.probe).not.toContain('subject(0)');
    expect(repair?.guard).toContain('assert(subject(0) === 0);');
    change('Expected 2', '25');
    expect(screen.queryByText('Download test')).toBeNull();

    await refreshPrimary(2, 'https://other.example.org');
    expect(screen.getByLabelText(limit)).toHaveValue('2');
    expect(screen.getByLabelText('Regression probe')).toHaveValue('');
    expect(screen.queryByLabelText('Export to test')).toBeNull();
  });

  it('preserves local check edits across proposal revisions without sharing them with repair', async () => {
    const { lab, project } = await panel();
    const events = renderHook(() => useRecording(project));
    selectDraft();
    const shared = "import {price} from 'r1/price'; assert(price === 4);";
    const local = shared + ' assert(price > 0); // local-only';
    const change = {
      path: 'r1/price.ts',
      revision: updated,
      reason: 'price',
      diff: { rows: [], additions: 1, deletions: 1, truncated: false },
    };
    const result = { summary: 'price', evidence: [], checks: [], plan: { id: 'one', changes: [change] } };
    lab.diagnose.mockResolvedValue(result);
    const verified = {
      before: { status: 'failed' as const, message: 'reproduced', diagnostics: [] },
      after: { status: 'passed' as const, message: 'fixed', diagnostics: [] },
    };
    lab.verify.mockResolvedValue(verified);
    fireEvent.change(screen.getByLabelText('Regression probe'), { target: { value: shared } });
    fireEvent.click(screen.getByText(/Review local changes/));
    const check = await screen.findByLabelText('Local check');
    expect(events.result.current?.events).toMatchObject([
      { summary: 'Prepared local changes for review', outcome: 'ok' },
    ]);
    expect(check).toHaveValue(shared);
    fireEvent.click(screen.getByText('Run isolated check'));
    await screen.findByText(/The check reproduced the bug/);
    const apply = () => screen.getByText('Apply verified changes…');
    expect(apply()).toBeEnabled();
    fireEvent.change(check, { target: { value: local } });
    expect(apply()).toBeDisabled();
    fireEvent.click(screen.getByText('Edit proposal locally'));
    expect(screen.getByLabelText('Regression probe')).toHaveValue(shared);
    fireEvent.change(draft(), { target: { value: updated + ';' } });
    fireEvent.click(screen.getByText(/Review local changes/));
    expect(await screen.findByLabelText('Local check')).toHaveValue(local);
    expect(apply()).toBeDisabled();
    fireEvent.click(screen.getByText('Run isolated check'));
    await screen.findByText(/The check reproduced the bug/);
    expect(lab.verify).toHaveBeenLastCalledWith('one', local);
    fireEvent.click(screen.getByText('Revise investigation'));
    lab.diagnose.mockResolvedValueOnce({
      ...result,
      repair: { baseline: verified.before, attempts: [], verified },
    });
    fireEvent.click(screen.getByText('Run repair loop'));
    const fixed = await screen.findByLabelText('Local check');
    expect(fixed).toHaveValue(shared);
    expect(fixed).toHaveAttribute('readonly');
    expect(lab.diagnose.mock.lastCall?.[0].repair?.probe).toBe(shared);
    expect(JSON.stringify(lab.diagnose.mock.calls)).not.toContain('local-only');
    fireEvent.click(screen.getByText('Edit proposal locally'));
    fireEvent.click(screen.getByText(/Review local changes/));
    expect(await screen.findByLabelText('Local check')).toHaveValue(local);
    fireEvent.click(screen.getByText('Replace local check with regression probe'));
    expect(screen.getByLabelText('Local check')).toHaveValue(shared);
    expect(apply()).toBeDisabled();
  });

  it('clears verification on edit and ignores late verdicts for the previous plan', () => {
    const file = { repo: 'r0', path: 'price.ts', start: 1, text: initial, editable: true, index: 1 };
    const result: Diagnosis = {
      summary: 'price',
      evidence: [],
      checks: [],
      plan: {
        id: 'one',
        changes: [
          {
            path: 'r0/price.ts',
            reason: 'price',
            revision: updated,
            diff: { rows: [], additions: 1, deletions: 1, truncated: false },
          },
        ],
      },
    };
    const results = {
      before: { status: 'failed' as const, message: '', diagnostics: [] },
      after: { status: 'passed' as const, message: '', diagnostics: [] },
    };
    const state: Editor = { drafts: [file], result, results, project: 'interrupted' };
    const edited = diagnosisEditor(state, { type: 'proposalEdited' });
    expect(edited).toEqual({ drafts: [{ ...file, revision: updated }] });
    const second = diagnosisEditor(edited, {
      type: 'proposalReceived',
      result: { ...result, plan: { id: 'two', changes: [] } },
      revision: 'new',
    });
    expect(diagnosisEditor(second, { type: 'verificationFinished', id: 'one', results })).toBe(second);
    expect(diagnosisEditor(second, { type: 'projectFinished', id: 'one', project: 'interrupted' })).toBe(
      second,
    );
    expect(diagnosisEditor(second, { type: 'verificationFinished', id: 'two', results }).results).toBe(
      results,
    );
  });

  it('removes obsolete trace destinations and ignores a delayed result after refresh', async () => {
    const { lab, update, refreshPrimary } = await panel();
    const trace = (target: string) => ({
      results: [],
      partial: false,
      links: [{ from: 'r0', path: 'order.js', line: 1, specifier: 'billing', to: 'r1', target }],
    });
    lab.search.mockResolvedValue(trace('old.js'));
    const search = screen.getByText('Trace locally');
    fireEvent.click(search);
    await screen.findByText('r1/old.js');
    await refreshPrimary(2);
    expect(screen.queryByText('r1/old.js')).toBeNull();
    let release!: (value: ReturnType<typeof trace>) => void;
    lab.search.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    fireEvent.click(search);
    await update();
    await act(async () => release(trace('old.js')));
    expect(screen.queryByText('r1/old.js')).toBeNull();
    lab.search.mockResolvedValue(trace('current.js'));
    fireEvent.click(search);
    fireEvent.click(await screen.findByText('r1/current.js'));
    await act(async () => {});
    expect(lab.source).toHaveBeenLastCalledWith('shop', 'r1', 'current.js', 1, 60);
    await update();
    expect(screen.queryByRole('button', { name: 'r1/current.js' })).toBeNull();
  });
});

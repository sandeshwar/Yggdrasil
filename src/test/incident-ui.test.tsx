import { fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Query, Workspace } from '../shared/platform';
import type { InquiryRequest } from '../shared/inquiry';
import { Investigation } from '../renderer/assistant/Investigation';

const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeEach(() =>
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true }),
);
afterEach(() => {
  vi.unstubAllGlobals();
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

const privateLog =
  'TypeError: order is undefined [internal-ticket-37]\n    at checkout (/runner/app/cart.ts:2:13)';
function setup(
  ci = false,
  debuggerStack?: string,
  runtime?: import('../renderer/assistant/failure').RuntimeSummary,
) {
  let rows: import('../shared/recall').MemoryEntry[] = [];
  let changed = false;
  const query = vi.fn(async (q: Query) => {
    switch (q.type) {
      case 'recall':
        if (q.scope !== 'cases') return [];
        if (q.action === 'save')
          rows = [
            {
              id: 'one',
              time: 1,
              title: q.draft.title,
              note: q.draft.note,
              refs: q.draft.refs.map((ref) => ({ ...ref, state: 'current' })),
            },
          ];
        if (q.action === 'delete') rows = [];
        return changed
          ? rows.map((row) => ({ ...row, refs: row.refs.map((ref) => ({ ...ref, state: 'changed' })) }))
          : rows;
      case 'detail':
        return { path: q.path, lines: 3 };
      case 'search':
        return [{ path: 'cart.ts' }];
      case 'semantic':
        return { hits: [], partial: false };
      case 'investigate':
        return { matches: [], related: [], partial: false };
      case 'source':
        return ['export function checkout(order){', '  return order.id;', '}'];
      case 'inspect':
        return { issues: [], duplicates: [], cycle: [], tests: [] };
      case 'dataflow':
        return { nodes: [], edges: [] };
      case 'knowledge':
        return { nodes: [], edges: [], steps: [] };
      case 'history':
        return [];
      default:
        throw new Error('Unexpected incident tool ' + q.type);
    }
  });
  const inquire = vi.fn(async (_req: InquiryRequest) => ({
    answer: 'Check the caller',
    findings: [],
    verification: [],
    rounds: [[0]],
  }));
  const cancel = vi.fn();
  vi.stubGlobal('yggdrasil', { query, assistant: { inquire, cancel } });
  const go = vi.fn(),
    diagnose = vi.fn();
  function view(version = 1, endpoint = 'https://example.org/v1/chat/completions') {
    const workspace = { id: 'project', summary: { updated: version } } as Workspace;
    return (
      <Investigation
        workspace={workspace}
        incident={{ ci, stackText: privateLog, debuggerStack, runtime }}
        pin={{ path: 'cart.ts', line: 2 }}
        go={go}
        back={vi.fn()}
        settings={null}
        connection={{ endpoint, model: 'example', key: '' }}
        diagnose={diagnose}
      />
    );
  }
  const { rerender } = render(view());
  return {
    query,
    go,
    diagnose,
    inquire,
    cancel,
    invalidate: () => {
      changed = true;
    },
    refresh: (v: number, endpoint?: string) => rerender(view(v, endpoint)),
  };
}
it('keeps logs out of the model and shares only an explicit selection with diagnosis', async () => {
  const { query, inquire, diagnose, refresh } = setup();
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Use trace from Search'));
  fireEvent.click(screen.getByText('Trace locally'));
  await screen.findByText('Missing value · local lead');
  expect(inquire).not.toHaveBeenCalled();
  const select = screen.getByLabelText('Select cart.ts');
  const send = screen.getByText('Investigate with model');
  expect(select).not.toBeChecked();
  expect(send).toBeDisabled();
  fireEvent.click(select);
  refresh(1, 'https://example.org/other');
  expect(select).not.toBeChecked();
  fireEvent.click(select);
  fireEvent.click(send);
  await screen.findByText('Check the caller');
  expect(inquire).toHaveBeenCalledTimes(1);
  const request = inquire.mock.calls[0][0];
  expect(request.excerpts).toEqual([
    { path: 'cart.ts', start: 1, text: 'export function checkout(order){\n  return order.id;\n}' },
  ]);
  expect(JSON.stringify(request)).not.toMatch(/internal-ticket|runner/);
  fireEvent.click(screen.getByText('Continue in diagnosis'));
  expect(diagnose).toHaveBeenCalledWith({ question: request.question, samples: request.excerpts });
  refresh(2);
  expect(screen.queryByText('Check the caller')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Stack trace or build output')).toHaveValue(privateLog);
  expect(screen.queryByText('Continue in diagnosis')).not.toBeInTheDocument();
}, 15000);

it('keeps a custom question through a retrace but requires fresh approval for the evidence', async () => {
  const { refresh, inquire, diagnose, query } = setup();
  const label = 'Question for the model or diagnosis';
  const custom = 'Why does guest checkout lose the order ID after two refreshes?';
  fireEvent.click(screen.getByText('Use trace from Search'));
  fireEvent.click(screen.getByText('Trace locally'));
  fireEvent.change(await screen.findByLabelText(label), { target: { value: custom } });
  fireEvent.click(screen.getByLabelText('Select cart.ts'));
  refresh(1);
  expect(screen.getByLabelText(label)).toHaveValue(custom);
  expect(screen.getByLabelText('Select cart.ts')).toBeChecked();
  refresh(2);
  expect(screen.queryByLabelText('Select cart.ts')).toBeNull();
  expect(screen.getByLabelText('Stack trace or build output')).toHaveValue(privateLog);
  fireEvent.click(screen.getByText('Trace locally'));
  expect(await screen.findByLabelText(label)).toHaveValue(custom);
  expect(screen.getByLabelText('Select cart.ts')).not.toBeChecked();
  expect(screen.getByText('Investigate with model')).toBeDisabled();
  expect(screen.getByText('Build regression test')).toBeDisabled();
  expect(screen.getByText('Continue in diagnosis')).toBeDisabled();
  expect(JSON.stringify(query.mock.calls)).not.toContain(custom);
  expect(inquire).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('Select cart.ts'));
  fireEvent.click(screen.getByText('Continue in diagnosis'));
  expect(diagnose).toHaveBeenCalledWith(expect.objectContaining({ question: custom }));
  fireEvent.click(screen.getByText('Investigate with model'));
  await screen.findByText('Check the caller');
  expect(inquire.mock.calls[0][0].question).toBe(custom);
  expect(JSON.stringify(inquire.mock.calls)).not.toContain('internal-ticket');

  fireEvent.change(screen.getByLabelText('Stack trace or build output'), {
    target: { value: 'TypeError: another error\n    at checkout (cart.ts:2)' },
  });
  fireEvent.click(screen.getByText('Trace locally'));
  expect(await screen.findByLabelText(label)).not.toHaveValue(custom);
  expect(screen.getByLabelText('Select cart.ts')).not.toBeChecked();
});

it('can start from the validated local CI line without importing other stack text or report data', async () => {
  const { query, inquire, go } = setup(true);
  fireEvent.click(screen.getByText('Trace locally'));
  await screen.findByText('CI annotation');
  expect(JSON.stringify(query.mock.calls)).not.toMatch(/internal-ticket|runner/);
  fireEvent.click(screen.getAllByText('cart.ts · L2', { selector: 'button' })[0]);
  expect(go).toHaveBeenCalledWith('cart.ts', 'Source', 2);
  expect(inquire).not.toHaveBeenCalled();
}, 15000);
it('discards a pending lookup on cancellation before it can read source', async () => {
  const { query, cancel } = setup();
  let finish!: (value: [{ path: string }]) => void;
  query.mockImplementationOnce(
    () =>
      new Promise<[{ path: string }]>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByText('Use trace from Search'));
  fireEvent.click(screen.getByText('Trace locally'));
  await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('Stop'));
  await act(async () => {
    finish([{ path: 'cart.ts' }]);
  });
  expect(cancel).toHaveBeenCalled();
  expect(query).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('How to verify')).not.toBeInTheDocument();
}, 15000);

it('reopens reviewed locations only, keeps raw logs and manual prompts private and clears prior sharing approvals', async () => {
  const { query, inquire, refresh, invalidate } = setup();
  fireEvent.click(screen.getByText('Use trace from Search'));
  fireEvent.click(screen.getByText('Trace locally'));
  await screen.findByText('Ranked hypotheses', undefined, { timeout: 5000 });
  fireEvent.click(screen.getByText('Investigation history'));
  await screen.findByText(/No saved investigations/, undefined, { timeout: 5000 });
  fireEvent.change(screen.getByLabelText(/Follow-up note/), {
    target: { value: 'Check amount\npassword=private-password' },
  });
  fireEvent.change(screen.getByLabelText('Question for the model or diagnosis'), {
    target: { value: 'SENSITIVE-MODEL-PROMPT' },
  });
  fireEvent.click(screen.getByLabelText('Select cart.ts'));
  fireEvent.click(screen.getByText('Save investigation'));
  await screen.findByText('Investigation saved locally.');
  const saves = query.mock.calls.map(([q]) => q).filter((q) => q.type === 'recall' && q.action === 'save');
  expect(saves).toEqual([
    {
      type: 'recall',
      scope: 'cases',
      generation: 1,
      workspace: 'project',
      action: 'save',
      draft: {
        title: 'Missing value',
        note: 'Check amount\n[credential removed]',
        refs: [{ path: 'cart.ts', line: 2 }],
      },
    },
  ]);
  fireEvent.click(screen.getByText(/Missing value · cart.ts/));
  fireEvent.click(await screen.findByText('Add to repository memory'));
  expect(query.mock.calls.some(([q]) => q.type === 'recall' && !q.scope)).toBe(false);
  fireEvent.click(screen.getByText('Confirm memory'));
  await screen.findByText(/separate note was saved/);
  expect(query.mock.calls.filter(([q]) => q.type === 'recall' && !q.scope)).toHaveLength(1);
  query.mockClear();
  fireEvent.click(screen.getByText('Resume locally'));
  await screen.findByText(/Using previously saved locations/);
  expect(screen.getByLabelText('Select cart.ts')).not.toBeChecked();
  expect(screen.getByLabelText('Question for the model or diagnosis')).not.toHaveValue(
    'SENSITIVE-MODEL-PROMPT',
  );
  expect(JSON.stringify(query.mock.calls)).not.toMatch(
    /private-password|internal-ticket|SENSITIVE-MODEL-PROMPT|Check amount/,
  );
  expect(inquire).not.toHaveBeenCalled();
  invalidate();
  refresh(2);
  fireEvent.click(await screen.findByText(/Missing value · cart.ts.*Recheck sources/));
  expect(screen.getByText('Resume locally')).toBeDisabled();
  expect(screen.queryByText('Add to repository memory')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Remove investigation'));
  expect(query.mock.calls.some(([q]) => q.type === 'recall' && q.action === 'delete')).toBe(false);
  fireEvent.click(screen.getByText('Confirm removal'));
  await screen.findByText('Investigation removed from history.');
  expect(screen.queryByText('Resume locally')).not.toBeInTheDocument();
}, 20000);

it('prefills debugger coordinates for a local trace and hands selected read-only evidence to the test builder', async () => {
  const { diagnose, query, inquire } = setup(false, 'at checkout (cart.ts:2)');
  expect(screen.getByLabelText('Stack trace or build output')).toHaveValue('at checkout (cart.ts:2)');
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Trace locally'));
  const button = await screen.findByText('Build regression test');
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Inspect excerpt for cart.ts'));
  expect(document.activeElement?.textContent).toMatch(/Stack · input line/);
  expect(screen.getByLabelText('Select cart.ts')).not.toBeChecked();
  fireEvent.click(screen.getByLabelText('Select cart.ts'));
  fireEvent.click(button);
  expect(diagnose).toHaveBeenCalledWith(
    expect.objectContaining({
      reproduce: true,
      lead: expect.objectContaining({ path: 'cart.ts', line: 2 }),
      samples: [
        { path: 'cart.ts', start: 1, text: 'export function checkout(order){\n  return order.id;\n}' },
      ],
    }),
  );
  expect(inquire).not.toHaveBeenCalled();
}, 15000);

it('keeps captured timing and status out of approved model requests and the saved checkpoint', async () => {
  const { query, inquire } = setup(false, undefined, {
    status: 'Error',
    elapsed: '417 ms',
    self: '219 ms',
    longest: true,
    uncertain: true,
    sourceChecked: true,
    compared: { status: 'OK', baseline: '52 ms', delta: '+365 ms', selfDelta: '+201 ms' },
  });
  expect(screen.getByText(/Recorded span · Error/)).toHaveTextContent('417 ms elapsed');
  expect(screen.getByText(/Missing links or inconsistent/)).toBeInTheDocument();
  expect(screen.getByText(/Source matched the recorded deployment/)).toBeInTheDocument();
  expect(screen.getByText(/Baseline · OK/)).toHaveTextContent('52 ms');
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Trace locally'));
  await screen.findByText('Runtime investigation · local lead');
  fireEvent.click(screen.getByLabelText('Select cart.ts'));
  fireEvent.click(screen.getByText('Investigate with model'));
  await screen.findByText('Check the caller');
  expect(JSON.stringify(inquire.mock.calls)).not.toMatch(
    /Error|417|219|365 ms|201 ms|52 ms|timing|span|internal-ticket/,
  );
  fireEvent.click(screen.getByText('Investigation history'));
  await screen.findByText(/No saved investigations/);
  fireEvent.click(screen.getByText('Save investigation'));
  await screen.findByText('Investigation saved locally.');
  expect(JSON.stringify(query.mock.calls)).not.toMatch(
    /417|219|365 ms|201 ms|52 ms|internal-ticket|Runtime investigation|privateLog|runner/,
  );
}, 15000);

it('requires new approval to carry an unsaved note into a different generation of evidence', async () => {
  const { refresh, query } = setup(true);
  fireEvent.click(screen.getByText('Trace locally'));
  await screen.findByText('Ranked hypotheses');
  fireEvent.click(screen.getByText('Investigation history'));
  await screen.findByText(/No saved investigations/);
  fireEvent.change(screen.getByLabelText(/Follow-up note/), { target: { value: 'Keep my note' } });
  refresh(2);
  expect(screen.getByLabelText(/Follow-up note/)).toHaveValue('Keep my note');
  fireEvent.click(screen.getByText('Trace locally'));
  await screen.findByText('Ranked hypotheses');
  expect(screen.getByText('Save investigation')).toBeDisabled();
  fireEvent.click(screen.getByText('Keep note for these locations'));
  expect(screen.getByText('Save investigation')).toBeEnabled();
  expect(query.mock.calls.some(([q]) => q.type === 'recall' && q.action === 'save')).toBe(false);
}, 15000);

it('opts into compiler links only for the selected investigation and invalidates prior approvals', async () => {
  const { query, inquire } = setup(true);
  const compiler = screen.getByLabelText('Check JS and TS compiler links');
  expect(compiler).not.toBeChecked();
  fireEvent.click(compiler);
  fireEvent.click(screen.getByText('Trace locally'));
  await screen.findByText('Ranked hypotheses');
  expect(query.mock.calls.map(([item]) => item).filter((item) => item.type === 'knowledge')).toEqual([
    expect.objectContaining({ semantic: true, direction: 'out' }),
    expect.objectContaining({ semantic: true, direction: 'in' }),
  ]);
  fireEvent.click(screen.getByLabelText('Select cart.ts'));
  const label = 'Question for the model or diagnosis';
  fireEvent.change(screen.getByLabelText(label), { target: { value: '' } });
  fireEvent.click(compiler);
  expect(screen.queryByText('Ranked hypotheses')).toBeNull();
  fireEvent.click(screen.getByText('Trace locally'));
  expect(await screen.findByLabelText(label)).toHaveValue('');
  expect(screen.getByLabelText('Select cart.ts')).not.toBeChecked();
  fireEvent.click(screen.getByLabelText('Select cart.ts'));
  expect(screen.getByText('Investigate with model')).toBeDisabled();
  expect(screen.getByText('Continue in diagnosis')).toBeDisabled();
  expect(inquire).not.toHaveBeenCalled();
}, 10000);

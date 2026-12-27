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
function setup(ci = false) {
  const query = vi.fn(async (q: Query) => {
    switch (q.type) {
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
        incident={{ ci, stackText: privateLog }}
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

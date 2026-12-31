import { useDomMethods } from './domMethods';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Finder, type SearchState } from '../renderer/Search';
import { IndexRevision, NativeDialog } from '../renderer/ui';
import type { Hit, Query } from '../shared/platform';

useDomMethods([
  [
    HTMLDialogElement.prototype,
    'showModal',
    function (this: HTMLDialogElement) {
      this.open = true;
      this.querySelector('button')?.focus();
    },
  ],
  [
    HTMLDialogElement.prototype,
    'close',
    function (this: HTMLDialogElement) {
      this.open = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
  ],
]);
afterEach(() => vi.unstubAllGlobals());

/** Answers one kind of search and finds nothing for the others. */
function only(mode: string, q: Query, hits: Hit[]) {
  if (q.type === 'search') return q.mode === mode ? hits : [];
  return { hits: [], incomplete: false };
}

it('keeps the workspace operation modal until cancellation completes, then restores the launcher', () => {
  const cancel = vi.fn();
  function Launcher() {
    const [loading, set] = useState(false);
    return (
      <>
        <button onClick={() => set(true)}>Refresh</button>
        {loading && (
          <NativeDialog title="Opening workspace" cancel={cancel}>
            <button onClick={() => set(false)}>Finish</button>
          </NativeDialog>
        )}
      </>
    );
  }
  render(<Launcher />);
  const trigger = screen.getByRole('button', { name: 'Refresh' });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Opening workspace' });
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  fireEvent.click(dialog);
  expect(cancel).not.toHaveBeenCalled();
  expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
  expect(cancel).toHaveBeenCalledOnce();
  expect(dialog).toHaveAttribute('open');
  fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
  expect(trigger).toHaveFocus();
});

it('announces keyboard search selection and defers to composition and other controls', async () => {
  const hits = ['alpha.ts', 'beta.ts'].map((path) => ({ path, label: path, kind: 'TypeScript' }));
  const choose = vi.fn();
  vi.stubGlobal('yggdrasil', { query: async () => hits });
  render(<Finder initial={{}} choose={choose} close={vi.fn()} stackText="" saveStack={vi.fn()} />);
  const field = screen.getByRole('textbox', { name: 'Search' });
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription(/navigate/);
  await screen.findByRole('button', { name: /beta.ts/ });
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(screen.getByRole('button', { name: /beta.ts/ }), { key: 'ArrowDown' });
  expect(choose).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('1 of 2');
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  expect(screen.getByRole('status')).toHaveTextContent(/2 of 2.*beta.ts/);
  expect(screen.getByRole('button', { name: /beta.ts/ })).toHaveAttribute('aria-current', 'true');
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith(hits[1]);
});

it.each(['pending', 'resolved'])(
  'invalidates a %s stack frame lookup when the source disappears',
  async (state) => {
    const hit = { path: 'src/cart.ts', kind: 'TypeScript', label: 'cart.ts' };
    let finish!: (hits: (typeof hit)[]) => void;
    const first = new Promise<(typeof hit)[]>((resolve) => {
      finish = resolve;
    });
    const query = vi.fn(async (): Promise<(typeof hit)[]> => []).mockReturnValueOnce(first);
    vi.stubGlobal('yggdrasil', { query });
    const show = (revision: number) => (
      <IndexRevision.Provider value={revision}>
        <Finder
          initial={{ stack: true }}
          stackText="at f (cart.ts:1:2)"
          choose={vi.fn()}
          close={vi.fn()}
          saveStack={vi.fn()}
        />
      </IndexRevision.Provider>
    );
    const view = render(show(1));
    await waitFor(() => expect(query).toHaveBeenCalledOnce());
    const jump = 'src/cart.ts · L1';
    if (state === 'resolved') {
      await act(async () => finish([hit]));
      expect(screen.getByTitle(jump)).toBeVisible();
    }
    view.rerender(show(2));
    expect(screen.queryByTitle(jump)).toBeNull();
    await screen.findByText('No matching frames yet');
    if (state === 'pending') await act(async () => finish([hit]));
    expect(query).toHaveBeenCalledTimes(2);
    expect(screen.queryByTitle(jump)).toBeNull();
    expect(screen.getByText('No matching frames yet')).toBeVisible();
  },
);

it('keeps spaces and scoped directories in stack locations with competing files', async () => {
  const choose = vi.fn();
  const paths = ['src/@acme/pay.ts', 'src/acme/pay.ts', 'src/billing fee.ts', 'src/fee.ts'];
  vi.stubGlobal('yggdrasil', {
    query: async ({ query }: { query: string }) =>
      paths.filter((path) => path.includes(query)).map((path) => ({ path, label: path, kind: 'TypeScript' })),
  });
  render(
    <Finder
      initial={{ stack: true }}
      stackText={[
        '    at /work/shop/src/@acme/pay.ts:2:7',
        '    at /work/shop/src/billing fee.ts:3:7',
        'checkout@file:///work/shop/src/@acme/pay.ts:4:7',
        '    at async C:\\work\\shop\\src\\billing fee.ts:5:7',
      ].join('\n')}
      choose={choose}
      close={vi.fn()}
      saveStack={vi.fn()}
    />,
  );
  for (const [path, line] of [
    [paths[0], 2],
    [paths[2], 3],
    [paths[0], 4],
    [paths[2], 5],
  ] as const) {
    fireEvent.click(await screen.findByTitle(path + ' · L' + line));
    expect(choose).toHaveBeenLastCalledWith(expect.objectContaining({ path, line }));
  }
  expect(screen.queryByTitle('src/acme/pay.ts · L2')).toBeNull();
  expect(screen.queryByTitle('src/fee.ts · L3')).toBeNull();
});

it('shows stale text search coverage without concealing verified results', async () => {
  const query = vi.fn(async ({ type, query }: { type: string; query: string }) =>
    type === 'search'
      ? []
      : type === 'semantic'
        ? { hits: [] }
        : {
            hits: query === 'quokka' ? [{ path: 'b.ts', line: 1, label: 'quokka', kind: 'text' }] : [],
            incomplete: query !== 'absent',
            limited: query === 'broad',
          },
  );
  vi.stubGlobal('yggdrasil', { query });
  render(
    <Finder
      initial={{ first: 'text', query: 'changed' }}
      choose={vi.fn()}
      close={vi.fn()}
      stackText=""
      saveStack={vi.fn()}
    />,
  );
  expect(await screen.findByText('No verified matches')).toBeVisible();
  expect(screen.getByText(/Refresh the index/)).toBeVisible();
  expect(screen.queryByText('No matches')).toBeNull();
  const input = screen.getByLabelText('Search');
  fireEvent.change(input, { target: { value: 'quokka' } });
  expect(await screen.findByText('quokka')).toBeVisible();
  expect(screen.getByText(/Refresh the index/)).toBeVisible();
  fireEvent.change(input, { target: { value: 'broad' } });
  expect(await screen.findByText(/verification limit/)).toBeVisible();
  expect(screen.queryByText(/Refresh the index/)).toBeNull();
  fireEvent.change(input, { target: { value: 'absent' } });
  expect(await screen.findByText('No matches')).toBeVisible();
  expect(screen.queryByText(/Refresh the index/)).toBeNull();
});

it('follows a unique symbol across line shifts and avoids guessing between duplicates', async () => {
  let hits = ['quokkaA', 'quokkaB', 'quokkaC'].map((label, i) => ({
    label,
    kind: 'function',
    path: 'a.ts',
    line: i + 1,
  }));
  const choose = vi.fn();
  vi.stubGlobal('yggdrasil', { query: async (q: Query) => only('symbols', q, hits) });
  const view = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Finder
        initial={{ query: 'quokka' }}
        choose={choose}
        close={vi.fn()}
        stackText=""
        saveStack={vi.fn()}
      />
    </IndexRevision.Provider>
  );
  const ui = render(view(1));
  const field = screen.getByLabelText('Search');
  await screen.findByText('quokkaC');
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  hits = hits.map((hit) => ({ ...hit, line: hit.line + 1 }));
  ui.rerender(view(2));
  const moved = await screen.findByText('quokkaC');
  expect(moved.closest('button')).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('status')).toHaveTextContent(/3 of 3.*quokkaC.*line 4/);
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith(hits[2]);
  hits = [hits[0], { ...hits[2], line: 5 }, { ...hits[2], line: 6 }];
  ui.rerender(view(3));
  await screen.findByText('quokkaA');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/1 of 3.*quokkaA/));
});

it('keeps the highlighted result, live region and Enter aligned when the index changes', async () => {
  const [a, b, c] = ['alpha', 'beta', 'gamma'].map((label) => ({
    path: label + '.ts',
    line: 1,
    kind: 'function',
    label,
  }));
  let hits = [a, b, c];
  const choose = vi.fn();
  vi.stubGlobal('yggdrasil', { query: async (q: Query) => only('symbols', q, hits) });
  const view = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Finder initial={{ query: 'a' }} choose={choose} close={vi.fn()} stackText="" saveStack={vi.fn()} />
    </IndexRevision.Provider>
  );
  const ui = render(view(1));
  const field = screen.getByLabelText('Search');
  await screen.findByText('gamma');
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  expect(screen.getByRole('status')).toHaveTextContent(/3 of 3.*gamma/);
  hits = [c, a, b];
  ui.rerender(view(2));
  await screen.findByText('gamma');
  expect(screen.getByRole('status')).toHaveTextContent(/1 of 3.*gamma/);
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  hits = [a];
  ui.rerender(view(3));
  await screen.findByText('alpha');
  expect(screen.getByRole('status')).toHaveTextContent(/1 of 1.*alpha/);
  expect(screen.getByText('alpha').closest('button')).toHaveAttribute('aria-current', 'true');
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith(a);
  hits = [];
  ui.rerender(view(4));
  await screen.findByText('No matches');
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledTimes(1);
  hits = [c, b];
  ui.rerender(view(5));
  await screen.findByText('gamma');
  expect(screen.getByRole('status')).toHaveTextContent(/1 of 2.*gamma/);
});

const row = (path: string, label = path, line = 1): Hit => ({ path, label, line, kind: 'function' });
const meaning = (...hits: Hit[]) => ({ hits: hits.map((hit) => ({ ...hit, score: 1, matched: [] })) });
const groups = () => screen.queryAllByRole('region').map((group) => group.getAttribute('aria-label'));
function finder(answer: (q: Query) => unknown, initial: SearchState = {}, choose = vi.fn()) {
  const query = vi.fn(async (q: Query) => answer(q));
  vi.stubGlobal('yggdrasil', { query });
  const saveStack = vi.fn();
  render(<Finder initial={initial} choose={choose} close={vi.fn()} stackText="" saveStack={saveStack} />);
  const field = screen.getByRole<HTMLInputElement>('textbox');
  return {
    query,
    choose,
    saveStack,
    field,
    type: (value: string) => fireEvent.change(field, { target: { value } }),
  };
}

it('shows files, definitions, text and meaning from one input and expands a group', async () => {
  const many = Array.from({ length: 7 }, (_, i) => row(`f${i}.ts`));
  const { query, choose, field, type } = finder((q) => {
    if (q.type === 'semantic') return meaning(row('m.ts', 'related', 4));
    if (q.type === 'textSearch') return { hits: [row('t.ts', 'some pay text', 9)], incomplete: false };
    return q.type === 'search' && q.mode === 'files' ? many : [row('d.ts', 'payAll', 3)];
  });
  type('pay');
  await screen.findByRole('region', { name: 'Meaning' });
  expect(groups()).toEqual(['Files', 'Definitions', 'Text', 'Meaning']);
  expect(screen.queryByText('f5.ts', { selector: 'b' })).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('1 of 8 · Files');
  fireEvent.click(screen.getByRole('button', { name: 'Show all: Files' }));
  expect(field).toHaveFocus();
  expect(screen.getByText('f6.ts', { selector: 'b' })).toBeVisible();
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith(row('t.ts', 'some pay text', 9));
  query.mockClear();
  type('in:"my src" pay ');
  await waitFor(() => expect(query).toHaveBeenCalledTimes(4));
  expect(query.mock.calls.map(([q]) => q)).toEqual([
    { type: 'search', mode: 'files', query: 'pay', dir: 'my src' },
    { type: 'search', mode: 'symbols', query: 'pay', dir: 'my src' },
    { type: 'textSearch', query: 'pay ', dir: 'my src' },
    { type: 'semantic', query: 'pay', dir: 'my src' },
  ]);
  query.mockClear();
  type('in:my');
  expect(await screen.findByText(/Type a folder/)).toBeVisible();
  expect(query).not.toHaveBeenCalled();
});

it('puts a definition typed in full first, and text first when asked', async () => {
  const answer = (q: Query) =>
    q.type === 'semantic'
      ? meaning()
      : q.type === 'textSearch'
        ? { hits: [row('t.ts', 'new Order()', 9)], incomplete: false }
        : q.type === 'search' && q.mode === 'files'
          ? [row('Order.ts')]
          : [row('model.ts', 'Order', 3)];
  const { type } = finder(answer, { query: 'Order' });
  await waitFor(() => expect(groups()).toEqual(['Definitions', 'Files', 'Text']));
  type('Orde');
  await waitFor(() => expect(groups()).toEqual(['Files', 'Definitions', 'Text']));
  cleanup();
  finder(answer, { query: 'Order', first: 'text' });
  await waitFor(() => expect(groups()).toEqual(['Text', 'Files', 'Definitions']));
});

it('never puts a late result above one on screen and keeps the rest when one search fails', async () => {
  let finish!: (value: unknown) => void;
  const { field, choose, type } = finder((q) => {
    if (q.type === 'semantic') throw new Error('The search model could not be loaded.');
    if (q.type === 'textSearch') return new Promise((resolve) => (finish = resolve));
    return q.type === 'search' && q.mode === 'files' ? [row('a.ts')] : [];
  });
  type('alpha');
  await screen.findByText('a.ts', { selector: 'b' });
  expect(screen.getByText(/Searching…/)).toBeVisible();
  // Meaning has failed already, and text is still on its way.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
  expect(groups()).toEqual(['Files']);
  await act(async () => finish({ hits: [row('t.ts', 'alpha text', 2)], incomplete: false }));
  expect(groups()).toEqual(['Files', 'Text']);
  expect(screen.getByText('The search model could not be loaded.')).toBeVisible();
  expect(screen.queryByText(/Searching…/)).toBeNull();
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith(row('a.ts'));
});

it('lists everything when only one group has results', async () => {
  const close = Array.from({ length: 7 }, (_, i) => row(`m${i}.ts`));
  const { type } = finder((q) =>
    q.type === 'semantic' ? meaning(...close) : q.type === 'search' ? [] : { hits: [], incomplete: false },
  );
  type('stop the newsletter');
  expect(await screen.findByText(/No exact matches/)).toBeVisible();
  expect(screen.getByText('m6.ts', { selector: 'b' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
});

it('opens a path at its line without searching by meaning', async () => {
  const { query, choose, field, type } = finder((q) =>
    q.type === 'textSearch'
      ? { hits: [], incomplete: false }
      : q.type === 'search' && q.mode === 'files'
        ? [row('a.ts')]
        : [],
  );
  type('a.ts:12:3');
  await screen.findByText('a.ts', { selector: 'b' });
  await screen.findByText(/1 of 1/);
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith({ ...row('a.ts'), line: 12 });
  expect(query).toHaveBeenCalledWith({ type: 'search', mode: 'files', query: 'a.ts' });
  expect(query.mock.calls.some(([q]) => q.type === 'semantic')).toBe(false);
});

it('turns a pasted stack trace into its frames and leaves other text alone', async () => {
  const { saveStack, field } = finder(() => [row('src/cart.ts')]);
  const paste = (text: string) => fireEvent.paste(field, { clipboardData: { getData: () => text } });
  for (const text of ['src/cart.ts:4', 'one\ntwo', 'look at cart.ts']) expect(paste(text), text).toBe(true);
  const trace = 'Error: no price\n    at total (/app/src/cart.ts:4:2)';
  expect(paste(trace)).toBe(false);
  expect(saveStack).toHaveBeenCalledWith(trace);
  expect(screen.getByLabelText('Stack trace')).toHaveValue(trace);
  expect(await screen.findByTitle('src/cart.ts · L4')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back to search' }));
  expect(screen.getByLabelText('Search')).toHaveFocus();
});

it('picks a dependency target from files only', async () => {
  const { query, type } = finder(() => [row('a.ts')], { target: true });
  type('a.ts');
  await waitFor(() =>
    expect(query).toHaveBeenLastCalledWith({ type: 'search', mode: 'files', query: 'a.ts' }),
  );
  expect(query.mock.calls.every(([q]) => q.type === 'search' && q.mode === 'files')).toBe(true);
});

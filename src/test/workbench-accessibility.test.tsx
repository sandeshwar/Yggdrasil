import { useDomMethods } from './domMethods';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Finder } from '../renderer/Search';
import { IndexRevision, NativeDialog } from '../renderer/ui';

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
  render(
    <Finder initial={{ mode: 'files' }} choose={choose} close={vi.fn()} stackText="" saveStack={vi.fn()} />,
  );
  const field = screen.getByRole('textbox', { name: 'Search files' });
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription(/navigate/);
  await screen.findByRole('button', { name: /beta.ts/ });
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
  fireEvent.keyDown(screen.getByRole('button', { name: 'Files' }), { key: 'ArrowDown' });
  expect(choose).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('1 of 2');
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  expect(screen.getByRole('status')).toHaveTextContent(/2 of 2.*beta.ts/);
  expect(screen.getByRole('button', { name: /beta.ts/ })).toHaveAttribute('aria-current', 'true');
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith(hits[1], 'files');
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
          initial={{ mode: 'stack' }}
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
      initial={{ mode: 'stack' }}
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
    expect(choose).toHaveBeenLastCalledWith(expect.objectContaining({ path, line }), 'stack');
  }
  expect(screen.queryByTitle('src/acme/pay.ts · L2')).toBeNull();
  expect(screen.queryByTitle('src/fee.ts · L3')).toBeNull();
});

it('shows stale text search coverage without concealing verified results', async () => {
  const query = vi.fn(async ({ query }: { query: string }) => ({
    hits: query === 'quokka' ? [{ path: 'b.ts', line: 1, label: 'quokka', kind: 'text' }] : [],
    incomplete: query !== 'absent',
    limited: query === 'broad',
  }));
  vi.stubGlobal('yggdrasil', { query });
  render(
    <Finder
      initial={{ mode: 'text', query: 'changed' }}
      choose={vi.fn()}
      close={vi.fn()}
      stackText=""
      saveStack={vi.fn()}
    />,
  );
  expect(await screen.findByText('No verified matches')).toBeVisible();
  expect(screen.getByText(/Refresh the index/)).toBeVisible();
  expect(screen.queryByText('No matches')).toBeNull();
  const input = screen.getByLabelText('Search text');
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
  vi.stubGlobal('yggdrasil', { query: async () => hits });
  const view = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Finder
        initial={{ mode: 'symbols', query: 'quokka' }}
        choose={choose}
        close={vi.fn()}
        stackText=""
        saveStack={vi.fn()}
      />
    </IndexRevision.Provider>
  );
  const ui = render(view(1));
  const field = screen.getByLabelText('Search symbols');
  await screen.findByText('quokkaC');
  fireEvent.keyDown(field, { key: 'ArrowUp' });
  hits = hits.map((hit) => ({ ...hit, line: hit.line + 1 }));
  ui.rerender(view(2));
  const moved = await screen.findByText('quokkaC');
  expect(moved.closest('button')).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('status')).toHaveTextContent(/3 of 3.*quokkaC.*line 4/);
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(choose).toHaveBeenCalledWith(hits[2], 'symbols');
  hits = [hits[0], { ...hits[2], line: 5 }, { ...hits[2], line: 6 }];
  ui.rerender(view(3));
  await screen.findByText('quokkaA');
  expect(screen.getByRole('status')).toHaveTextContent(/1 of 3.*quokkaA/);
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
  vi.stubGlobal('yggdrasil', { query: async () => hits });
  const view = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Finder
        initial={{ mode: 'symbols', query: 'a' }}
        choose={choose}
        close={vi.fn()}
        stackText=""
        saveStack={vi.fn()}
      />
    </IndexRevision.Provider>
  );
  const ui = render(view(1));
  const field = screen.getByLabelText('Search symbols');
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
  expect(choose).toHaveBeenCalledWith(a, 'symbols');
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

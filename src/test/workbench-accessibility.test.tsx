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

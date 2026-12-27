import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Finder } from '../renderer/Search';
import { NativeDialog } from '../renderer/ui';

const prototype = HTMLDialogElement.prototype;
const original = ['showModal', 'close'].map(
  (key) => [key, Object.getOwnPropertyDescriptor(prototype, key)] as const,
);
beforeEach(() => {
  Object.defineProperty(prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
      this.querySelector('button')?.focus();
    },
  });
  Object.defineProperty(prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(prototype, key, descriptor);
    else Reflect.deleteProperty(prototype, key);
  }
});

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

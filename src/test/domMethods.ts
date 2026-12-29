import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

// Opt in per suite. Unmount dialogs while close() is still available, then
// restore the exact descriptors (including absent methods) for the next test.
export function useDomMethods(
  methods: readonly (readonly [object, string, unknown?])[] = [
    [HTMLElement.prototype, 'scrollIntoView'],
    [HTMLDialogElement.prototype, 'showModal'],
    [HTMLDialogElement.prototype, 'close'],
  ],
) {
  let originals: (PropertyDescriptor | undefined)[];
  beforeEach(() => {
    originals = methods.map(([proto, key]) => Object.getOwnPropertyDescriptor(proto, key));
    for (const [proto, key, value] of methods)
      Object.defineProperty(proto, key, { value: value ?? vi.fn(), configurable: true });
  });
  afterEach(() => {
    try {
      cleanup();
    } finally {
      methods.forEach(([proto, key], i) => {
        const descriptor = originals[i];
        if (descriptor) Object.defineProperty(proto, key, descriptor);
        else Reflect.deleteProperty(proto, key);
      });
    }
  });
}

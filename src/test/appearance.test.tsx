import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AppearanceProvider, initializeTheme, ThemePicker } from '../renderer/Appearance';

const key = 'yggdrasil.theme';
const root = document.documentElement;
const picker = () => screen.getByRole('combobox', { name: 'Theme' });

function mount() {
  return render(
    <AppearanceProvider initial={initializeTheme()}>
      <ThemePicker />
    </AppearanceProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
  root.removeAttribute('data-theme');
  root.removeAttribute('style');
});

describe('appearance', () => {
  it('recovers from an invalid preference and synchronizes changes from other tabs', () => {
    localStorage.setItem(key, 'unknown');
    mount();
    expect(picker()).toHaveValue('system');
    localStorage.setItem(key, 'dark');
    fireEvent(window, new StorageEvent('storage', { key, newValue: 'dark' }));
    expect(picker()).toHaveValue('dark');
    expect(root.dataset.theme).toBe('dark');
    localStorage.removeItem(key);
    fireEvent(window, new StorageEvent('storage', { key }));
    expect(picker()).toHaveValue('system');
  });

  it('keeps switching when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked');
    });
    mount();
    expect(picker()).toHaveValue('system');
    for (const value of ['dark', 'light']) {
      fireEvent.change(picker(), { target: { value } });
      expect(picker()).toHaveValue(value);
      expect(root.dataset.theme).toBe(value);
    }
  });
});

import { cleanup, render, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import {
  capture,
  decode,
  encode,
  maxBytes,
  move,
  workspaceKey,
  type Step,
} from '../renderer/investigations/steps';
import { Notebook } from '../renderer/investigations/Notebook';
import type { Platform, Workspace } from '../shared/platform';
import type { Location } from '../renderer/navigation';

const current: Location = {
  path: 'src/App.tsx',
  line: 10,
  view: 'Zoom',
  root: 'src/App.tsx',
  depth: 2,
  zoom: { dir: 'src', file: 'src/App.tsx', line: 10 },
};
const step: Step = {
  id: '0'.repeat(32),
  name: 'Follow request',
  location: current,
  note: 'First\nSecond',
  mode: '3d',
};
const workspace: Workspace = {
  id: '1'.repeat(64),
  location: '/private/checkout',
  name: 'checkout',
  entry: current.path,
  summary: { files: 15, symbols: 55, skipped: 0, edges: 33, languages: [], updated: 0 },
};

describe('investigation snapshots', () => {
  it('keeps bounded navigation settings and removes unrelated private data', () => {
    const location = {
      ...current,
      source: 'secret',
      token: 'secret',
      route: { nodes: [{ path: 'secret', language: 'Text' }], edges: [], truncated: false },
    };
    const encoded = encode(workspace.id, [{ ...step, location }]);
    expect(encoded).not.toContain('secret');
    expect(decode(workspace.id, encoded)[0].location).toMatchObject(current);
    expect(capture({ ...location, view: 'Assist' }).view).toBe('Source');
    expect(capture({ ...location, view: 'Profile' }).view).toBe('Source');
    expect(workspaceKey(workspace, true)).toEqual(workspace.id);
    expect(workspaceKey({ ...workspace, id: 'pick' }, false)).not.toContain(workspace.location);
    expect(() => workspaceKey({ ...workspace, id: '../../private' }, true)).toThrow();
    expect(
      capture({ ...location, view: 'Review', reviewRange: { base: 'HEAD~2', head: 'HEAD' } }).reviewRange
        ?.base,
    ).toBe('HEAD~2');
  });
  it('rejects cross-workspace imports, duplicate IDs, malformed paths and injected fields', () => {
    const bytes = encode(workspace.id, [step]);
    expect(() => decode('other', bytes)).toThrow(/another workspace/);
    expect(() => decode(workspace.id, '{')).toThrow();
    expect(() => decode(workspace.id, ' '.repeat(maxBytes + 1))).toThrow();
    expect(() => encode(workspace.id, [step, step])).toThrow();
    expect(() => encode(workspace.id, [{ ...step, id: '*' }])).toThrow();
    expect(() => encode(workspace.id, [{ ...step, note: 'a'.repeat(2001) }])).toThrow();
    for (const patch of [
      { path: '../escape' },
      { depth: 5 },
      { root: '/tmp/a.py' },
      { view: 'Assist' },
      { line: 0 },
      { zoom: { dir: '..' } },
      { zoom: { dir: 'src', file: 'src/Other.ts' } },
      { view: 'Review', reviewRange: { head: '--help', base: 'HEAD' } },
    ]) {
      const parsed = JSON.parse(bytes);
      Object.assign(parsed.steps[0].location, patch);
      expect(() => decode(workspace.id, JSON.stringify(parsed))).toThrow();
    }
  });
  it('moves steps without changing the original list', () => {
    const second = { ...step, id: '3'.repeat(32) };
    const rows = [step, second];
    expect(move(rows, 1, -1)).toEqual([second, step]);
    expect(move(rows, 0, -1)).toBe(rows);
    expect(rows[0]).toBe(step);
  });
});

describe('guided tours', () => {
  const query = vi.fn();
  beforeEach(() => {
    localStorage.clear();
    query.mockReset().mockResolvedValue({ lines: 22, length: 2 });
    window.yggdrasil = { query } as unknown as Platform;
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = true;
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn() });
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.restoreAllMocks();
    delete window.yggdrasil;
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });
  function props() {
    return {
      workspace: { ...workspace },
      current,
      mode: '3d' as const,
      go: vi.fn(),
      restore: vi.fn(),
      close: vi.fn(),
      desktop: true,
    };
  }
  function add(name: string) {
    fireEvent.change(screen.getByLabelText('Step name'), { target: { value: name } });
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
  }
  it(
    'reorders and persists named steps, and verifies indexed paths before restoring',
    { timeout: 12000 },
    async () => {
      const options = props();
      const { unmount } = render(<Notebook {...options} />);
      add('Overview');
      add('Detail');
      fireEvent.click(screen.getAllByTitle('Move up')[1]);
      expect(within(screen.getAllByRole('listitem')[0]).getByText('Detail')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Start tour'));
      await waitFor(() =>
        expect(options.restore).toHaveBeenCalledWith(
          expect.objectContaining({ path: current.path, zoom: current.zoom }),
          '3d',
        ),
      );
      expect(options.close).toHaveBeenCalledOnce();
      expect(query).toHaveBeenCalledWith({ type: 'detail', path: current.path });
      expect(localStorage.getItem(localStorage.key(0)!)).not.toContain(workspace.location);
      unmount();
      render(<Notebook {...options} />);
      expect(screen.getByText('Next step 2')).toBeInTheDocument();
      fireEvent.click(screen.getAllByTitle('Remove step')[1]);
      fireEvent.click(screen.getByText('Remove'));
      expect(screen.queryByText('Overview')).toBeNull();
    },
  );
  it('keeps browser steps ephemeral and blocks stale paths', { timeout: 12000 }, async () => {
    const options = { ...props(), desktop: false };
    const { unmount } = render(<Notebook {...options} />);
    add('Review');
    query.mockRejectedValueOnce(new Error('deleted'));
    fireEvent.click(screen.getByText('Start tour'));
    expect(await screen.findByRole('status')).toHaveTextContent('no longer available');
    expect(options.restore).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    unmount();
    render(<Notebook {...options} workspace={{ ...workspace }} />);
    expect(screen.queryByTitle('Open Review')).toBeNull();
  });
});

import { continueWorkspace } from '../renderer/session';
import { cleanup, render, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import {
  capture,
  decode,
  encode,
  maxBytes,
  mergeSteps,
  readExport,
  move,
  workspaceKey,
  type Step,
} from '../renderer/investigations/steps';
import { post, threads } from '../renderer/investigations/threads';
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
  it('supports v1 snapshots while keeping portable files behind explicit opt-in', () => {
    const one = JSON.stringify({ format: 'investigations-v1', workspace: workspace.id, steps: [step] });
    expect(decode(workspace.id, one)[0].name).toBe(step.name);
    const portable = encode(null, [step]);
    expect(portable).not.toContain(workspace.id);
    expect(() => decode(workspace.id, portable)).toThrow();
    expect(readExport(workspace.id, portable, true).portable).toBe(true);
    expect(() => readExport('other', one, true)).toThrow();
    const shared = encode(null, [
      {
        ...step,
        location: {
          ...current,
          view: 'Review',
          activity: true,
          timeline: true,
          reviewRange: { base: 'private', head: 'private' },
        },
      },
    ]);
    expect(shared).not.toContain('private');
    expect(readExport(workspace.id, shared, true).steps[0].location).toMatchObject({
      activity: true,
      timeline: false,
    });
  });
  it('retains unseen replies during concurrent resolution and merges both orders idempotently', () => {
    const first = post('Sam', 'comment', 'Is this covered?');
    const thread = threads([first])[0];
    const reply = { ...post('Jan', 'comment', 'One test still fails', thread), at: first.at - 5000 };
    const resolve = post('Sam', 'resolve', '', thread);
    const left = { ...step, discussion: [first, resolve] };
    const right = { ...step, discussion: [first, reply] };
    const merged = mergeSteps([left], [right]);
    expect(merged.events).toBe(1);
    expect(merged.steps).toEqual(mergeSteps([right], [left]).steps);
    expect(mergeSteps(merged.steps, [left]).events).toBe(0);
    const combined = threads(merged.steps[0].discussion)[0];
    expect(combined.resolved).toBe(false);
    const done = post('Sam', 'resolve', '', combined);
    const out = mergeSteps(
      [{ ...step, discussion: [...combined.events, done] }],
      [{ ...right, note: 'changed' }],
    );
    expect(threads(out.steps[0].discussion)[0].resolved).toBe(true);
    expect(out.differences).toBe(1);
    expect(out.steps[0].note).toEqual(step.note);
    expect(left.discussion).toHaveLength(2);
  });
  it('rejects malformed chains, duplicate IDs, unsafe text and conflicting immutable anchors', () => {
    const first = post('Sam', 'comment', 'Thanks');
    const other = post('Jan', 'comment', 'Question');
    const reply = post('Jan', 'comment', 'Reply', threads([first])[0]);
    const local = { ...step, discussion: [first] };
    for (const discussion of [
      [first, first],
      [reply],
      [reply, first],
      [first, other, { ...reply, parents: [first.id, other.id] }],
      [{ ...first, id: step.id }],
      [{ ...first, at: 1e24 }],
      [{ ...first, text: 'spoof\u202E' }],
      [{ ...first, author: ' ' }],
      [{ ...first, action: 'bogus' }],
    ]) {
      expect(() => encode(null, [{ ...step, discussion } as Step])).toThrow();
    }
    expect(() => mergeSteps([local], [{ ...local, discussion: [{ ...first, text: 'forged' }] }])).toThrow(
      /Conflicting/,
    );
    expect(() => mergeSteps([local], [{ ...local, location: { ...current, line: 22 } }])).toThrow(
      /Conflicting/,
    );
    const extra = { ...local, discussion: [{ ...first, secret: 'top-secret' }] };
    expect(encode(null, [extra])).not.toContain('top-secret');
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
  it('keeps the memory fallback through background revisions after a storage failure', () => {
    const options = props();
    const first = render(<Notebook {...options} />);
    add('Saved on disk');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Quota exceeded');
    });
    add('For export');
    first.unmount();
    const next = { ...options.workspace };
    continueWorkspace(options.workspace, next);
    const reopened = render(<Notebook {...options} workspace={next} />);
    expect(screen.getByText('Saved on disk')).toBeVisible();
    expect(screen.getByText('For export')).toBeVisible();
    expect(localStorage.getItem(localStorage.key(0)!)).not.toContain('For export');
    reopened.unmount();
    render(<Notebook {...options} workspace={{ ...next }} />);
    expect(screen.queryByText('For export')).toBeNull();
  });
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
  it('manages a discussion, then hands only the selected position to Auri', { timeout: 12000 }, async () => {
    const options = props();
    const { unmount } = render(<Notebook {...options} />);
    add('Entry');
    const click = (text: string) => fireEvent.click(screen.getByText(text));
    const fill = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    click('Discuss');
    fill('Comment', 'Initial question');
    expect(screen.getByText('Start thread')).toBeDisabled();
    fill('Your name', 'Jane');
    click('Start thread');
    click('Reply');
    fill('Reply text', 'See file');
    click('Post reply');
    click('Resolve');
    expect(screen.getByText('0 open · 1 resolved')).toBeVisible();
    click('Reopen');
    unmount();
    render(<Notebook {...options} />);
    click('1 open · 0 resolved');
    expect(screen.getByText('Initial question')).toBeVisible();
    expect(screen.getByText('See file')).toBeVisible();
    click('Ask Auri');
    await waitFor(() => expect(options.go).toHaveBeenCalledWith(current.path, 'Assist', 10));
    expect(options.close).toHaveBeenCalledOnce();
  });
  it(
    'requires confirmation for portable notebooks and imports all anchors or none',
    { timeout: 12000 },
    async () => {
      const options = props();
      render(<Notebook {...options} />);
      const text = encode(null, [
        step,
        { ...step, id: 'a'.repeat(32), location: { ...current, view: 'Source', line: 80 } },
      ]);
      fireEvent.change(screen.getByLabelText('Import investigation file'), {
        target: { files: [{ size: text.length, text: async () => text }] },
      });
      const confirm = await screen.findByText('Import copy');
      expect(query).not.toHaveBeenCalled();
      fireEvent.click(confirm);
      expect(await screen.findByRole('status')).toHaveTextContent('Missing file or line');
      expect(localStorage.length).toEqual(0);
      query.mockResolvedValue({ lines: 200 });
      fireEvent.click(confirm);
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Steps added · 2'));
      expect(options.go).not.toHaveBeenCalled();
      expect(options.restore).not.toHaveBeenCalled();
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

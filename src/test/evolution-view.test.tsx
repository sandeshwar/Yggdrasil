import { continueWorkspace } from '../renderer/session';
import { IndexRevision } from '../renderer/ui';
import { parseCoverage } from '../renderer/evolution/coverage';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Workspace, Platform } from '../shared/platform';
import type { EvolutionResult } from '../shared/evolution';
import { atFrame, heat, hottest, replay } from '../renderer/evolution/replay';
import { Evolution } from '../renderer/evolution/Evolution';

const base = '0'.repeat(40),
  first = '1'.repeat(40),
  head = '2'.repeat(40);
const result: EvolutionResult = {
  head,
  dir: '',
  shallow: false,
  truncated: false,
  reducedWindow: false,
  skipped: 0,
  tip: ['src/new.ts', 'lib/moved.ts', 'stable.ts'],
  commits: [
    {
      hash: first,
      parent: base,
      author: 'Pia',
      date: '2025-02-01T09:22:00Z',
      subject: 'First step',
      files: [
        { path: 'src/new.ts', status: 'A', kind: 'text', additions: 4, deletions: 0 },
        { path: 'src/old.ts', status: 'M', kind: 'text', additions: 1, deletions: 2 },
      ],
    },
    {
      hash: head,
      parent: first,
      author: 'Reed',
      date: '2025-02-03T14:02:00Z',
      subject: 'Second step',
      files: [
        {
          path: 'lib/moved.ts',
          oldPath: 'src/old.ts',
          status: 'R',
          kind: 'text',
          additions: 1,
          deletions: 1,
        },
        { path: 'legacy.ts', status: 'D', kind: 'text', additions: 0, deletions: 2 },
      ],
    },
  ],
};
it('reconstructs directory sizes and credits each author once per touched area per commit', () => {
  const tape = replay(result, '');
  const initial = atFrame(tape, 0, 'churn');
  expect(initial.summary.files).toBe(3);
  expect(initial.summary.churn).toBe(0);
  expect(initial.rows.map((r) => r.area.key)).not.toContain('lib/');
  const middle = atFrame(tape, 1, 'churn');
  expect(middle.summary.files).toBe(4);
  expect(middle.rows[0]).toMatchObject({ files: 2, frequency: 1, authors: 1, churn: 7, ownership: 100 });
  const final = atFrame(tape, 2, 'churn');
  expect(final.summary).toMatchObject({ files: 3, delta: 0, frequency: 2, churn: 11 });
  expect(final.rows[0]).toMatchObject({
    area: { key: 'src/' },
    files: 1,
    frequency: 2,
    authors: 2,
    ownership: 50,
    churn: 7,
  });
  expect(final.rows.find((r) => r.area.key === 'lib/')).toMatchObject({ files: 1, delta: 1, churn: 2 });
  expect(final.rows.find((r) => r.area.key === 'legacy.ts')).toMatchObject({ files: 0, delta: -1, churn: 2 });
  expect(hottest(final.summary, 2)[0]).toEqual({ path: 'src/new.ts', last: 1, frequency: 1, lines: 4 });
  const nested = replay(result, 'src');
  expect(atFrame(nested, 2, 'frequency').rows[0]).toMatchObject({
    area: { key: 'src/old.ts' },
    delta: -1,
    files: 0,
    churn: 3,
    frequency: 2,
  });
  expect(heat(0, 0, 'churn')).toBe(0);
  expect(heat(50, 100, 'ownership')).toBe(3);
  expect(heat(7, 7, 'churn')).toBe(5);
});

it('avoids invented file counts when the snapshot is unavailable', () => {
  const tape = replay({ ...result, tip: null }, '');
  expect(atFrame(tape, 0, 'churn').rows).toEqual([]);
  expect(atFrame(tape, 2, 'churn').summary).toMatchObject({ files: null, churn: 11 });
});

describe('time machine controls', () => {
  const original = window.yggdrasil;
  afterEach(() => {
    window.yggdrasil = original;
    vi.useRealTimers();
  });
  it('distinguishes a shorter retry from a confirmed earlier transition', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ ...result, reducedWindow: true })
      .mockResolvedValueOnce({ ...result, truncated: true });
    window.yggdrasil = { query } as unknown as Platform;
    render(<Evolution workspace={{ name: 'repo' } as Workspace} compare={vi.fn()} go={vi.fn()} />);
    expect(await screen.findByText(/shorter history window/)).toBeVisible();
    expect(screen.queryByText('Earlier revisions available')).toBeNull();
    fireEvent.click(screen.getByText('Load revisions'));
    expect(await screen.findByText('Earlier revisions available')).toBeVisible();
    expect(screen.queryByText(/shorter history window/)).toBeNull();
  });
  it('retains the selected snapshot and metric until the hash leaves the window', async () => {
    let current = result;
    window.yggdrasil = { query: vi.fn(async () => current) } as unknown as Platform;
    const compare = vi.fn();
    const session = { id: 'repo', name: 'repo' } as Workspace;
    const show = (revision: number) => {
      const workspace = { ...session };
      continueWorkspace(session, workspace);
      return (
        <IndexRevision.Provider value={revision}>
          <Evolution workspace={workspace} compare={compare} go={vi.fn()} />
        </IndexRevision.Provider>
      );
    };
    const view = render(show(1));
    fireEvent.click(await screen.findByLabelText('Previous snapshot'));
    fireEvent.change(screen.getByLabelText('Heatmap metric'), { target: { value: 'ownership' } });
    const next = {
      ...result.commits[1],
      hash: '3'.repeat(40),
      parent: head,
      subject: 'Newest step',
      files: [],
    };
    for (const revision of [2, 3]) {
      if (revision === 3) current = { ...result, head: next.hash, commits: [...result.commits, next] };
      view.rerender(show(revision));
      await screen.findByText('First step');
      expect(screen.getByLabelText('Heatmap metric')).toHaveValue('ownership');
      fireEvent.click(screen.getByText('Compare revision'));
      expect(compare).toHaveBeenLastCalledWith(base, first);
    }
    const restored = current;
    current = { ...current, commits: [], tip: [] };
    view.rerender(show(4));
    await screen.findByText('No history to show');
    current = restored;
    view.rerender(show(5));
    await screen.findByText('Newest step');
    expect(screen.getByLabelText('Heatmap metric')).toHaveValue('ownership');
    fireEvent.click(screen.getByLabelText('Previous snapshot'));
    fireEvent.click(screen.getByLabelText('Previous snapshot'));
    await screen.findByText('First step');
    current = { ...current, commits: [result.commits[1], next] };
    view.rerender(show(6));
    await screen.findByText('Newest step');
    fireEvent.click(screen.getByText('Compare revision'));
    expect(compare).toHaveBeenLastCalledWith(head, next.hash);
    fireEvent.click(screen.getByText('Load revisions'));
    expect(await screen.findByLabelText('Heatmap metric')).toHaveValue('churn');
  });
  it('plays snapshots locally, drills into a folder and follows immutable commits', async () => {
    const compare = vi.fn(),
      go = vi.fn(),
      query = vi.fn().mockResolvedValue(result);
    window.yggdrasil = { query } as unknown as Platform;
    // Drive the initial deferred query and playback on the same clock. A
    // stalled event loop must not race a real-time DOM polling deadline.
    vi.useFakeTimers();
    render(<Evolution workspace={{ name: 'repo' } as Workspace} compare={compare} go={go} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('Second step')).toBeInTheDocument();
    const slider = screen.getByLabelText('Revision snapshot');
    expect(slider).toHaveValue('2');
    fireEvent.click(screen.getByLabelText('Play history'));
    expect(slider).toHaveValue('0');
    act(() => vi.advanceTimersByTime(1200));
    expect(slider).toHaveValue('1');
    fireEvent.click(screen.getByLabelText('Pause history'));
    act(() => vi.advanceTimersByTime(2500));
    expect(slider).toHaveValue('1');
    vi.useRealTimers();
    fireEvent.click(screen.getByText('Compare revision'));
    expect(compare).toHaveBeenLastCalledWith(base, first);
    fireEvent.click(screen.getByLabelText('Next snapshot'));
    fireEvent.change(screen.getByLabelText('Heatmap metric'), { target: { value: 'ownership' } });
    fireEvent.click(screen.getByLabelText(/src\/ · .*50%/));
    fireEvent.click(screen.getByText('Explore folder'));
    expect(screen.getByLabelText(/src\/new.ts · .*100%/)).toBeInTheDocument();
    expect(query).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTitle('Open current source for src/new.ts'));
    await waitFor(() => expect(go).toHaveBeenCalledWith('src/new.ts', 'Source', 1));
    fireEvent.click(screen.getByLabelText('Parent folder'));
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '../outside' } });
    expect(screen.getByText('Load revisions')).toBeDisabled();
  });
});

describe('local Cobertura overlays', () => {
  const src =
    '<class filename="src/new.ts" complexity="4.2"><lines><line number="1" hits="1"/><line number="2" hits="0"/></lines></class>';
  const second =
    '<class filename="src/new.ts" complexity="2"><lines><line number="1" hits="0"/></lines></class>';
  const xml =
    '<coverage><packages><package><classes>' +
    src +
    second +
    src.replace('src/new.ts', '../other.ts') +
    '</classes></package></packages></coverage>';
  it('shows coverage only at the report inventory and clears it without a network query', async () => {
    const original = window.yggdrasil;
    const query = vi.fn().mockResolvedValue(result);
    window.yggdrasil = { query } as unknown as Platform;
    try {
      render(<Evolution workspace={{ name: 'repo' } as Workspace} compare={vi.fn()} go={vi.fn()} />);
      const upload = await screen.findByLabelText('Open Cobertura report');
      fireEvent.change(upload, { target: { files: [{ size: xml.length, text: async () => xml }] } });
      await screen.findByText(/1 matched file · 1 skipped class/);
      const metric = screen.getByLabelText('Heatmap metric');
      expect(metric).toHaveValue('gap');
      expect(screen.getByLabelText(/src\/ · .*50%/)).toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('Previous snapshot'));
      expect(metric).toHaveValue('churn');
      expect(screen.queryByText('Reported complexity')).toBeNull();
      fireEvent.click(screen.getByLabelText('Next snapshot'));
      expect(metric).toHaveValue('gap');
      fireEvent.click(screen.getByLabelText('Clear coverage'));
      expect(metric).toHaveValue('churn');
      expect(screen.queryByText('Change exposure')).toBeNull();
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      window.yggdrasil = original;
    }
  });
  it('keeps uploaded coverage while the inventory is pinned and drops it when HEAD moves', async () => {
    const original = window.yggdrasil;
    let history = result;
    window.yggdrasil = { query: vi.fn(async () => history) } as unknown as Platform;
    const session = { id: 'repo', name: 'repo' } as Workspace;
    const show = (revision: number) => {
      const workspace = { ...session };
      continueWorkspace(session, workspace);
      return (
        <IndexRevision.Provider value={revision}>
          <Evolution workspace={workspace} go={vi.fn()} compare={vi.fn()} />
        </IndexRevision.Provider>
      );
    };
    try {
      const view = render(show(1));
      const upload = await screen.findByLabelText('Open Cobertura report');
      fireEvent.change(upload, { target: { files: [{ size: xml.length, text: async () => xml }] } });
      await screen.findByText('Replace coverage');
      view.rerender(show(2));
      expect(await screen.findByLabelText('Heatmap metric')).toHaveValue('gap');
      expect(screen.getByText('Replace coverage')).toBeVisible();
      const next = {
        ...result.commits[1],
        hash: '3'.repeat(40),
        parent: head,
        subject: 'New head',
        files: [],
      };
      history = { ...result, head: next.hash, commits: [...result.commits, next] };
      view.rerender(show(3));
      expect(await screen.findByText('Import coverage')).toBeVisible();
      expect(screen.getByLabelText('Heatmap metric')).toHaveValue('churn');
      expect(screen.queryByLabelText('Clear coverage')).toBeNull();
    } finally {
      window.yggdrasil = original;
    }
  });
  it('merges line hits and scores only the reported paths with positive complexity', () => {
    const report = parseCoverage(xml, result.tip!);
    expect(report.files.size).toBe(1);
    expect(report.skipped).toBe(1);
    const data = atFrame(replay(result, ''), 2, 'exposure', report);
    expect(data.summary).toMatchObject({
      reported: 1,
      lines: 2,
      missed: 1,
      gap: 50,
      complexity: 4.2,
      exposure: 1,
    });
    expect(data.rows[0]).toMatchObject({ area: { key: 'src/' }, gap: 50, complexity: 4.2, exposure: 1 });
    expect(data.rows[1].exposure).toBe(-1);
    expect(data.peak).toBe(1);
  });
  it('rejects doctypes, entities, malformed data and untracked or oversized reports', () => {
    for (const value of [
      '<!DOCTYPE coverage>' + xml,
      '<!ENTITY myid "x">' + xml,
      xml.replace('hits="1"', 'hits="-1"'),
      'x'.repeat(2 * 1024 * 1024 + 1),
    ]) {
      expect(() => parseCoverage(value, result.tip!)).toThrow();
    }
    expect(() => parseCoverage(xml, [])).toThrow(/matched/);
  });
});

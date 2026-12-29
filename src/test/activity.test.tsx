import { continueWorkspace } from '../renderer/session';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Activity } from '../renderer/activity/Activity';
import {
  encodeActivity,
  parseActivity,
  allEvents,
  filteredEvents,
  summarize,
  MAX_LOG_BYTES,
} from '../shared/activity';
import type { Workspace } from '../shared/platform';

const sample = readFileSync('scripts/fixtures/activity.json', 'utf8');
const log = parseActivity(sample);
const first = JSON.parse(sample).events[0];
function input(...events: unknown[]) {
  return JSON.stringify({ version: 1, title: 'Session', events });
}
describe('local activity logs', () => {
  it('keeps timestamp order and discards unknown fields such as prompts', () => {
    const earlier = { ...first, at: '2025-01-01T09:00:00.900Z', actor: 'Builder 2', prompt: 'private' };
    const ordered = parseActivity(input(first, earlier, { ...first, actor: 'Reviewer' }));
    expect(ordered.events.map((e) => e.actor)).toEqual(['Builder 2', 'Builder', 'Reviewer']);
    expect(JSON.stringify(ordered)).not.toContain('private');
    expect(
      parseActivity(input({ ...first, action: 'test', line: undefined, path: undefined })).events[0].path,
    ).toBeUndefined();
  });
  it('rejects invalid paths, times, metadata and unbounded arrays', () => {
    for (const fields of [
      { path: '/etc/passwd' },
      { path: '../env' },
      { path: 'file://abc' },
      { path: 'a\\b' },
      { path: 'a/./b' },
      { path: undefined },
      { line: 0 },
      { line: 2.1 },
      { actor: 'a\u202eb' },
      { action: 'run' },
      { outcome: 'unknown' },
      { at: '2026-02-31T20:00:00Z' },
      { at: '2026-01-03T00:00:00' },
    ]) {
      expect(() => parseActivity(input({ ...first, ...fields }))).toThrow(/event 1/);
    }
    expect(() => parseActivity('{secret')).toThrow(/^Invalid JSON in activity log\.$/);
    expect(() => parseActivity(input())).toThrow(/5,000/);
    expect(() => parseActivity(input(...Array(5001).fill(first)))).toThrow(/5,000/);
    expect(() =>
      parseActivity(input(...Array.from({ length: 129 }, (_, i) => ({ ...first, actor: String(i) })))),
    ).toThrow(/128 actors/);
    expect(() => parseActivity('é'.repeat(MAX_LOG_BYTES / 2 + 1))).toThrow(/2 MiB/);
  });
  it('limits reported overlap to successful writes and applies inclusive elapsed time filters', () => {
    const stats = summarize(log.events);
    expect(stats).toMatchObject({ actors: 3, files: 2, failures: 1, tests: 2, passed: 1 });
    expect(stats.overlaps).toEqual([['src/Counter.tsx', new Set(['Builder', 'Reviewer'])]]);
    const selected = filteredEvents(log, { ...allEvents, path: 'counter', from: '21', to: '48' });
    expect(selected.map((e) => e.action)).toEqual(['edit', 'test', 'edit']);
    expect(summarize(selected.slice(0, 2)).overlaps).toHaveLength(0);
    expect(filteredEvents(log, { ...allEvents, actor: 'Verifier', outcome: 'failed' })).toEqual([
      log.events[3],
    ]);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const go = vi.fn(),
    query = vi.fn();
  const workspace = { id: 'demo' } as Workspace;
  vi.stubGlobal('yggdrasil', { query });
  class MockWorker {
    onmessage!: (msg: unknown) => void;
    terminate = vi.fn();
    postMessage() {
      jobs.push(this);
    }
  }
  const jobs: MockWorker[] = [];
  vi.stubGlobal('Worker', MockWorker);
  const mount = (project = workspace) => render(<Activity workspace={project} go={go} />);
  const panel = mount();
  const load = () =>
    fireEvent.change(screen.getByLabelText('Open activity log'), {
      target: { files: [new File([sample], 'example.json')] },
    });
  const done = (index: number, data: unknown = { log }) => act(() => jobs[index].onmessage({ data }));
  load();
  done(0);
  return { workspace, go, query, mount, panel, load, done, jobs };
}

it('replays without executing events, filters, restores cursor and isolates workspaces', () => {
  vi.useFakeTimers();
  const { go, query, mount, panel } = setup();
  fireEvent.click(screen.getByText('Play'));
  act(() => vi.advanceTimersByTime(1500));
  expect(screen.getByText(log.events[1].summary)).toBeVisible();
  fireEvent.click(screen.getByText('Next failure'));
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.getByText(log.events[3].summary)).toBeVisible();
  expect(screen.getByText('Play')).toBeVisible();
  expect(query).not.toHaveBeenCalled();
  expect(go).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'Verifier' } });
  fireEvent.click(screen.getByLabelText('Next event'));
  panel.unmount();
  const restored = mount();
  expect(screen.getByText(log.events[6].summary)).toBeVisible();
  fireEvent.change(screen.getByLabelText('Filter activity by path'), { target: { value: 'hooks.ts' } });
  expect(screen.getByText(/No events match/)).toBeVisible();
  fireEvent.click(screen.getByText('Reset filters'));
  expect(screen.getByText(log.events[0].summary)).toBeVisible();
  restored.unmount();
  mount({ id: 'different' } as Workspace);
  expect(screen.queryByText(log.title)).toBeNull();
});

it('retains the imported replay, filters and position after two background saves only', () => {
  const { workspace, panel, mount } = setup();
  fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'Verifier' } });
  fireEvent.click(screen.getByLabelText('Next event'));
  panel.unmount();
  const intermediate = { ...workspace },
    next = { ...workspace };
  continueWorkspace(workspace, intermediate);
  continueWorkspace(intermediate, next);
  const reopened = mount(next);
  expect(screen.getByLabelText('Actor')).toHaveValue('Verifier');
  expect(screen.getByText(log.events[6].summary)).toBeVisible();
  reopened.unmount();
  mount({ ...next });
  expect(screen.queryByText(log.title)).toBeNull();
});

it('cannot undo a clear via stale import and preserves a valid log on failed import', () => {
  const { load, done, jobs } = setup();
  load();
  done(1, { error: 'Invalid JSON' });
  expect(screen.getByRole('alert')).toHaveTextContent('Invalid JSON');
  expect(screen.getByText(log.title)).toBeVisible();
  load();
  fireEvent.click(screen.getByText('Clear log'));
  expect(jobs[2].terminate).toHaveBeenCalledOnce();
  done(2);
  expect(screen.queryByText(log.title)).toBeNull();
});

it('checks exact indexed paths and line bounds, ignores stale lookups and pins only the location', async () => {
  const { go, query } = setup();
  const jump = async (name: string) =>
    act(async () => {
      fireEvent.click(screen.getByText(name));
    });
  query
    .mockResolvedValueOnce({ path: 'src/App.tsx', lines: 9 })
    .mockRejectedValueOnce(new Error('not indexed'))
    .mockResolvedValueOnce({ path: 'src/App.tsx', lines: 20 });
  await jump('Open source');
  await jump('Ask Auri');
  expect(go).not.toHaveBeenCalled();
  await jump('Ask Auri');
  expect(go.mock.calls).toEqual([['src/App.tsx', 'Assist', 10]]);
  expect(query.mock.calls[0]).toEqual([{ type: 'detail', path: 'src/App.tsx' }]);
  let finish!: (detail: unknown) => void;
  query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await jump('Check impact');
  fireEvent.click(screen.getByLabelText('Next event'));
  await act(async () => finish({ path: 'src/App.tsx', lines: 20 }));
  expect(go).toHaveBeenCalledOnce();
});

it('keeps imported events until the user explicitly opens native activities, preserves a snapshot and erases only local records', () => {
  const clear = vi.fn();
  const { workspace, panel } = setup();
  const show = (recorded?: typeof log) => (
    <Activity workspace={workspace} go={vi.fn()} recorded={recorded} onClearRecording={clear} />
  );
  panel.rerender(show({ ...log, title: 'Recording' }));
  expect(screen.getByText(log.title)).toBeVisible();
  fireEvent.click(screen.getByText('Erase recording'));
  expect(screen.getByText(log.title)).toBeVisible();
  clear.mockClear();
  fireEvent.click(screen.getByText('Open recording'));
  fireEvent.click(screen.getByLabelText('Next event'));
  panel.rerender(show({ ...log, title: 'New recording' }));
  expect(screen.getByText('Recording')).toBeVisible();
  fireEvent.click(screen.getByText('Reload recording'));
  expect(screen.getByText('New recording')).toBeVisible();
  fireEvent.click(screen.getByText('Erase recording'));
  expect(screen.getByText('Agent activity')).toBeVisible();
  expect(clear).toHaveBeenCalledOnce();
});

it('excludes arbitrary properties from exported recordings and preserves timestamps', () => {
  const recorded = { ...log, prompt: 'private', events: log.events.map((e) => ({ ...e, key: 'private' })) };
  const encoded = encodeActivity(recorded);
  expect(encoded).not.toContain('private');
  expect(parseActivity(encoded)).toEqual(log);
});

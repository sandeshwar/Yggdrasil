// @vitest-environment node
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { WorkspaceIndex } from '../main/core/index';
import { DirectoryMonitor } from '../main/core/monitor';

function monitoredIndex() {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'ygg-reconcile-')));
  const index = new WorkspaceIndex(root, ':memory:');
  const refresh = vi.fn((paths: string[]) => index.refresh(undefined, undefined, paths));
  const monitor = new DirectoryMonitor(root, refresh, () => {});
  Object.assign(index.incremental, { watch: monitor.watch, begin: monitor.begin, end: monitor.end });
  return {
    root,
    index,
    refresh,
    monitor,
    close() {
      monitor.enable(false);
      index.close();
      fs.rmSync(root, { force: true, recursive: true });
    },
  };
}

it('rediscovers missing additions and restores nested watches after a failed full scan', async () => {
  const { root, index, refresh, monitor, close } = monitoredIndex();
  try {
    const write = (file: string, body: string) => fs.writeFileSync(join(root, file), body);
    fs.mkdirSync(join(root, 'nested'));
    write('nested/b.ts', 'export const earlier = 1');
    write('a.ts', 'export const a = 1');
    const initial = index.refresh();
    expect(monitor.state().watching).toBe(2);
    write('new.ts', 'export const addition = 2');
    const fail = vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => {
      throw new Error('transient directory read failure');
    });
    try {
      expect(() => refresh(['new.ts'])).toThrow('transient directory read failure');
    } finally {
      fail.mockRestore();
    }
    expect(index.summary().updated).toBe(initial.updated);
    expect(monitor.state()).toMatchObject({ watching: 1, limited: true });
    write('a.ts', 'export const edited = 3');
    expect(refresh(['a.ts']).files).toBe(3);
    expect(index.contains('new.ts')).toBe(true);
    expect(monitor.state()).toMatchObject({ watching: 2, limited: false });
    write('nested/b.ts', 'export const replacement = 4');
    await vi.waitFor(() => expect(index.search('symbols', 'replacement', 1)).toHaveLength(1), {
      timeout: 4000,
    });
    expect(index.search('symbols', 'earlier', 1)).toHaveLength(0);
  } finally {
    close();
  }
});

it('schedules a limited sweep after failed discovery and resumes healthy intervals on recovery', () => {
  vi.useFakeTimers();
  const { root, index, refresh, monitor, close } = monitoredIndex();
  try {
    fs.rmdirSync(root);
    expect(() => index.refresh()).toThrow();
    expect(monitor.state()).toMatchObject({ watching: 0, limited: true });
    fs.mkdirSync(root);
    vi.advanceTimersByTime(60000 + 449);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledExactlyOnceWith([]);
    expect(monitor.state()).toMatchObject({ watching: 1, limited: false });
    vi.advanceTimersByTime(300000 + 449);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    close();
    vi.useRealTimers();
  }
});

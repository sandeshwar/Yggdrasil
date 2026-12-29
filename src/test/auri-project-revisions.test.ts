// @vitest-environment node
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { AssistantController } from '../main/assistant/controller.js';
import { projectChecks } from '../main/assistant/projectChecks.js';
import type { Repositories } from '../main/assistant/repositories.js';
import type { Session } from '../main/session.js';
import { compareVersions } from '../main/assistant/verifyEngine.js';
import * as verification from '../main/assistant/verify.js';

// Exercise the real collection, approval and controller gates without Docker.
// Inspect the two snapshots at the CLI boundary and interleave a reconciliation.
const spawn = vi.hoisted(() => vi.fn());
// Model the same Unix runner as the Docker CLI and socket fixtures, without
// changing the platform for filesystem and path handling in the test process.
const platform = vi.hoisted(() => vi.fn(() => 'linux'));
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  platform,
}));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn,
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    existsSync: (file: string) =>
      file === '/usr/local/bin/docker' || file === '/var/run/docker.sock' || fs.existsSync(file),
  };
});

it('refuses a Windows Docker host before reading the project or asking for consent', async () => {
  platform.mockReturnValueOnce('win32');
  const confirm = vi.fn();
  await expect(
    projectChecks({} as Session, [], 'node:24', 'node', new AbortController().signal, confirm),
  ).rejects.toThrow('local Unix Docker socket');
  expect(confirm).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

it.each(['confirmation', 'baseline', 'proposal', 'after run', 'apply', 'no change'])(
  'pins unselected project tests through %s',
  async (phase) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'auri-suite-')));
    const path = 'price.js';
    const text = 'export const price=1;';
    const revision = 'export const price=2;';
    const files: Record<string, string> = { [path]: text, 'price.test.js': 'assert(price===2)' };
    const session = {
      project: { id: 'shop' },
      root,
      indexRevision: 1,
      query: async (q: { type: string; path: string }) =>
        q.type === 'list' ? Object.keys(files).map((path) => ({ path, directory: false })) : [files[q.path]],
    };
    function refresh(stage: string) {
      if (phase !== stage) return;
      files['price.test.js'] = 'assert(price===3)';
      session.indexRevision++;
    }
    const repos = {
      resolve: () => session,
      list: () => [{ alias: 'r0' }],
      source: async () => [text],
    } as unknown as Repositories;
    const confirm = vi.fn(async () => {
      refresh('apply');
      return true;
    });
    const assistant = new AssistantController(() => session as unknown as Session, confirm, repos);
    const snapshots: Record<string, string>[] = [];
    spawn.mockImplementation(() => {
      const stdout = new EventEmitter();
      const stdin = Object.assign(new EventEmitter(), {
        end: (json?: string): void => {
          if (!json) {
            stdout.emit('data', Buffer.from('sha256:' + 'a'.repeat(64) + ' linux 0'));
            child.emit('close', 0);
            return;
          }
          const snapshot = Object.fromEntries(JSON.parse(json));
          snapshots.push(snapshot);
          refresh(snapshots.length === 1 ? 'baseline' : 'proposal');
          child.emit(
            'close',
            snapshot[path] === revision && snapshot['price.test.js'] === 'assert(price===2)' ? 0 : 1,
          );
        },
      });
      const child = Object.assign(new EventEmitter(), { stdout, stdin, stderr: new EventEmitter() });
      return child;
    });
    vi.spyOn(verification, 'verify').mockImplementation((files, probe, _signal, packages = {}) =>
      compareVersions({ files, probe, packages }),
    );
    try {
      writeFileSync(join(root, path), text);
      const { plan } = await assistant.diagnose({
        workspace: 'shop',
        report: 'Wrong price',
        files: [{ repo: 'r0', path, start: 1, text, editable: true }],
        replacements: [{ index: 0, text: revision }],
      });
      const id = plan!.id;
      await assistant.verify(id, "import {price} from 'r0/price'; assert(price===2);");
      const result = await assistant.checkProject(id, 'node:24', 'node', async () => {
        refresh('confirmation');
        return true;
      });
      expect(snapshots).toHaveLength(phase === 'confirmation' ? 0 : phase === 'baseline' ? 1 : 2);
      if (['confirmation', 'baseline', 'proposal'].includes(phase))
        expect(result).toMatchObject({ interrupted: expect.stringMatching(/changed/) });
      else expect(result).toMatchObject({ before: { status: 'failed' }, after: { status: 'passed' } });
      refresh('after run');
      if (phase === 'no change') expect(await assistant.write(id, false)).toBe(true);
      else await expect(assistant.write(id, false)).rejects.toThrow(/changed|project check/);
      expect(confirm).toHaveBeenCalledTimes(phase === 'apply' || phase === 'no change' ? 1 : 0);
      expect(readFileSync(join(root, path), 'utf8')).toBe(phase === 'no change' ? revision : text);
    } finally {
      vi.restoreAllMocks();
      spawn.mockReset();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

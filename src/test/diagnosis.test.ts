import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseDiagnosis, stageDiagnosis, trialFiles } from '../main/assistant/diagnosis.js';
import { AssistantController } from '../main/assistant/controller.js';
import type { Repositories } from '../main/assistant/repositories.js';
import type { Session } from '../main/session.js';
import { verify } from '../main/assistant/verify.js';
import type { Scope } from '../shared/diagnosis.js';

vi.mock('../main/assistant/verify.js', () => ({ verify: vi.fn() }));
const roots: string[] = [];
const files: Scope[] = [
  { repo: 'r0', path: 'index.ts', text: 'export const value = 3;', editable: true, start: 2 },
  { repo: 'r1', path: 'index.ts', text: 'export const tax = 0;', editable: false, start: 2 },
];
const edit = { index: 0, before: 'value = 3', after: 'value = 4', reason: 'Use the new price.' };
const request = {
  workspace: 'shop',
  report: 'Wrong price',
  files,
  replacements: [{ index: 0, text: 'export const value = 4;' }],
};
function setup() {
  const sessions = files.map(({ text, repo }, i) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'auri-proposal-')));
    roots.push(root);
    writeFileSync(join(root, 'index.ts'), '// supporting context\n' + text + '\n');
    return { project: { id: i ? repo : 'shop' }, root } as Session;
  });
  const repos = {
    resolve: (alias: string) => sessions[Number(alias.slice(1))],
    source: async (repo: string) => [files.find((f) => f.repo === repo)!.text],
    list: () => [
      { alias: 'r0', name: 'shop' },
      {
        alias: 'r1',
        name: 'tax',
        packageName: '@demo/tax',
        entry: 'index.ts',
        verificationEntry: 'index.ts',
      },
    ],
  } as unknown as Repositories;
  const consent = vi.fn(async () => true);
  const assistant = new AssistantController(() => sessions[0], consent, repos);
  return {
    assistant,
    consent,
    repos,
    caller: join(sessions[0].root, 'index.ts'),
    support: join(sessions[1].root, 'index.ts'),
  };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.resetAllMocks();
});
it('limits citations to the actual lines and aliases of selected source', () => {
  const ref = { title: 'Wrong value', detail: 'See constant', line: 2, path: 'r0/index.ts' };
  const raw = JSON.stringify({
    summary: 'pricing',
    evidence: [ref, { ...ref, line: 1 }, { ...ref, path: 'r1/else.ts' }],
    edits: [edit],
  });
  const parsed = parseDiagnosis(raw, files);
  expect(parsed.response.evidence).toEqual([ref]);
  expect(parsed.edits).toEqual([edit]);
  expect(parseDiagnosis('Free text', files).edits).toEqual([]);
});
it('discards the whole group on an unsafe, duplicate, read-only or missing target', () => {
  for (const other of [
    edit,
    { ...edit, index: 1 },
    { ...edit, index: -1 },
    { ...edit, index: 2 },
    { ...edit, index: 0, after: '\0' },
  ]) {
    const parsed = parseDiagnosis(JSON.stringify({ summary: 'pricing', edits: [edit, other] }), files);
    expect(parsed.response.notice).toMatch(/No edits staged/);
    expect(parsed.edits).toEqual([]);
  }
});
it('stages an offline edit, maps a supporting package and rejects stale supporting context', async () => {
  const { repos, support, caller } = setup();
  const { response, trial } = await stageDiagnosis(repos, request, new AbortController().signal);
  expect(response.summary).toBe('Local revisions ready for comparison. No model contacted.');
  expect(response.plan?.changes[0].path).toBe('r0/index.ts');
  expect(trial?.packages['@demo/tax']).toBe('r1/index.ts');
  const versions = trialFiles(repos, trial!);
  expect(versions[0].after).toContain('value = 4');
  expect(versions[1].after).toEqual(versions[1].before);
  expect(readFileSync(caller, 'utf8')).toEqual(versions[0].before);
  writeFileSync(support, '// modified');
  expect(() => trialFiles(repos, trial!)).toThrow(/changed/);
});
it('round-trips a maximum model fragment with surrounding context through the local editor', async () => {
  const { assistant, caller, consent } = setup();
  const after = ('value = 4 /*\n' + ('x'.repeat(158) + '\n').repeat(100)).padEnd(15998) + '*/';
  const response = JSON.stringify({ summary: 'price', edits: [{ ...edit, after }] });
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      Response.json({ choices: [{ finish_reason: 'stop', message: { content: response } }] }),
    );
  try {
    const diagnosis = await assistant.diagnose({
      workspace: request.workspace,
      files,
      report: request.report,
      connection: { model: 'local', key: '', endpoint: 'http://localhost:1/mock' },
    });
    const revision = diagnosis.plan!.changes[0].revision;
    expect(revision).toBe(files[0].text.replace(edit.before, after));
    expect(revision.length).toBeGreaterThan(16000);
    const local = await assistant.diagnose({ ...request, replacements: [{ index: 0, text: revision }] });
    expect(local.plan!.changes[0].diff).toEqual(diagnosis.plan!.changes[0].diff);
    expect(local.plan!.id).not.toBe(diagnosis.plan!.id);
    await expect(assistant.write(local.plan!.id, false)).rejects.toThrow(/regression/);
    expect(fetch).toHaveBeenCalledOnce();
    expect(consent).not.toHaveBeenCalled();
    expect(readFileSync(caller, 'utf8')).toContain(files[0].text);
  } finally {
    fetch.mockRestore();
  }
});

it('retains fragment, local revision, unsafe text and diff limits', async () => {
  const { assistant } = setup();
  const oversized = JSON.stringify({ summary: 'price', edits: [{ ...edit, after: 'a'.repeat(16001) }] });
  expect(parseDiagnosis(oversized, files).edits).toEqual([]);
  for (const text of ['x'.repeat(24001), 'a'.repeat(18000) + '\0']) {
    await expect(assistant.diagnose({ ...request, replacements: [{ index: 0, text }] })).rejects.toThrow(
      /too large or unsafe/,
    );
  }
  const largeDiff = await assistant.diagnose({
    ...request,
    replacements: [{ index: 0, text: '// more\n'.repeat(301) }],
  });
  expect(largeDiff.plan).toBeUndefined();
  expect(largeDiff.summary).toBe('No model contacted.');
  expect(largeDiff.notice).toMatch(/smaller edit/);
});

it('rejects forged, duplicated and stale source before any model request', async () => {
  const { assistant } = setup();
  const connection = { model: 'fixture', endpoint: 'http://localhost:1/mock', key: '' };
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected'));
  try {
    for (const selections of [
      [files[0], files[0]],
      [{ ...files[0], text: 'altered' }],
      [{ ...files[0], path: '../other.ts' }],
      Array(9).fill(files[0]),
    ]) {
      await expect(
        assistant.diagnose({ workspace: 'shop', files: selections, report: 'Failure', connection }),
      ).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});
it('requires a failing baseline, a passing proposal and a live token even for local drafts', async () => {
  const { assistant, consent } = setup();
  const { plan } = await assistant.diagnose(request);
  const id = plan!.id;
  await expect(assistant.write(id, false)).rejects.toThrow(/regression/);
  const passed = { status: 'passed' as const, message: 'ok', diagnostics: [] };
  const failed = { ...passed, status: 'failed' as const };
  for (const [before, after] of [
    [passed, passed],
    [failed, failed],
    [failed, passed],
    [passed, passed],
  ]) {
    vi.mocked(verify).mockResolvedValueOnce({ before, after });
    await assistant.verify(id, 'assert(true)');
    if (before === failed && after === passed) continue;
    await expect(assistant.write(id, false)).rejects.toThrow(/regression/);
  }
  assistant.cancel();
  await expect(assistant.write(id, false)).rejects.toThrow(/matching/);
  expect(consent).not.toHaveBeenCalled();
});
it('refuses verification when another worker updates a supporting cache during the run', async () => {
  const { assistant, repos, consent } = setup();
  const { plan } = await assistant.diagnose(request);
  vi.mocked(verify).mockImplementationOnce(async () => {
    repos.resolve('r1').checkGeneration = async () => {
      throw new Error('The workspace index changed.');
    };
    return {
      before: { status: 'failed', message: 'failure', diagnostics: [] },
      after: { status: 'passed', message: 'fixed', diagnostics: [] },
    };
  });
  await expect(assistant.verify(plan!.id, 'check')).rejects.toThrow(/index changed/);
  await expect(assistant.write(plan!.id, false)).rejects.toThrow(/regression/);
  expect(consent).not.toHaveBeenCalled();
});

it('rechecks unchanged supporting files after native confirmation', async () => {
  const { assistant, consent, support, caller } = setup();
  const { plan } = await assistant.diagnose(request);
  const before = { status: 'failed' as const, message: 'failure', diagnostics: [] };
  vi.mocked(verify).mockResolvedValue({ before, after: { ...before, status: 'passed' } });
  await assistant.verify(plan!.id, 'check');
  consent.mockImplementationOnce(async () => {
    writeFileSync(support, 'changed');
    return true;
  });
  await expect(assistant.write(plan!.id, false)).rejects.toThrow(/changed/);
  expect(readFileSync(caller, 'utf8')).toContain('value = 3');
});

it.each(['redirect', 'blocked export', 'duplicate'])(
  'rejects a package %s before verification and during confirmation',
  async (change) => {
    const { assistant, consent, repos, caller } = setup();
    const listed = repos.list();
    const updated = listed.map((repo) => ({ ...repo }));
    if (change === 'redirect') updated[1].entry = 'new.ts';
    else if (change === 'blocked export') delete updated[1].verificationEntry;
    else updated.push({ alias: 'r2', name: 'duplicate', packageName: '@demo/tax', files: 1 });
    const list = vi.spyOn(repos, 'list');
    const { plan } = await assistant.diagnose(request);
    const id = plan!.id;
    list.mockReturnValue(updated);
    await expect(assistant.verify(id, 'check')).rejects.toThrow(/Package resolution changed/);
    expect(verify).not.toHaveBeenCalled();

    list.mockReturnValue(listed);
    const before = { status: 'failed' as const, message: 'failure', diagnostics: [] };
    vi.mocked(verify).mockResolvedValueOnce({ before, after: { ...before, status: 'passed' } });
    await assistant.verify(id, 'check');
    consent.mockImplementationOnce(async () => {
      list.mockReturnValue(updated);
      return true;
    });
    await expect(assistant.write(id, false)).rejects.toThrow(/Package resolution changed/);
    expect(consent).toHaveBeenCalledOnce();
    expect(readFileSync(caller, 'utf8')).toContain('value = 3');
  },
);

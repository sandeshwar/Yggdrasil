// @vitest-environment node
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generate, targets } from '../renderer/assistant/generate';
import { AssistantController } from '../main/assistant/controller.js';
import type { Repositories } from '../main/assistant/repositories.js';
import type { Session } from '../main/session.js';
import type { DiagnosisRequest } from '../shared/diagnosis.js';
import type { VerificationFile } from '../shared/verification.js';
import * as projects from '../main/assistant/projectChecks.js';
import { containerArgs, eligible, projectChecks, projectSnapshot } from '../main/assistant/projectChecks.js';
import type { Change } from '../main/assistant/edits.js';

// The verification engine runs for real. Bypass only the compiled worker entry
// in Vitest. The packaged smoke check exercises the normal worker boundary.
vi.mock('../main/assistant/verify.js', async (importOriginal) => {
  const api = await importOriginal<typeof import('../main/assistant/verify.js')>();
  const run = async (
    files: VerificationFile[],
    probe: string,
    signal: AbortSignal,
    packages: Record<string, string>,
    baselineTargets?: string[],
  ) => {
    signal.throwIfAborted();
    const { compareVersions } = await import('../main/assistant/verifyEngine.js');
    return compareVersions({ files, probe, packages, baselineTargets });
  };
  return {
    ...api,
    baseline: async (...args: Parameters<typeof run>) => (await run(...args)).before,
    verify: run,
  };
});

const scope = {
  path: 'price.js',
  repo: 'r0',
  start: 2,
  editable: true,
  text: 'export function price(q){return q*2}',
};
const req: DiagnosisRequest = {
  workspace: 'shop',
  report: 'The invoice is too low.',
  files: [scope],
  connection: { endpoint: 'http://127.0.0.1:9876/v1/chat/completions', model: 'fixture', key: 'private-key' },
  repair: { attempts: 3, probe: "import {price} from 'r0/price'; assert(price(4)===16);" },
};
const roots: string[] = [];
function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'repair-test-')));
  roots.push(root);
  const path = join(root, 'price.js');
  const original = '// hidden-marker\n' + scope.text + '\n';
  writeFileSync(path, original);
  const session = { root, project: { id: 'shop' } } as Session;
  const repos = {
    resolve: () => session,
    source: async () => [scope.text],
    detail: async () => ({ imports: [] }),
    list: () => [{ alias: 'r0', name: 'shop' }],
  } as unknown as Repositories;
  const confirm = vi.fn(async () => true);
  const assistant = new AssistantController(() => session, confirm, repos);
  return { assistant, confirm, root, path, original };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type ModelEdit = { index: number; before: string; after: string };
function provider(...answers: (number | 'invalid' | 'readonly' | 'throws' | 'constant' | ModelEdit[])[]) {
  const fetch = vi.fn(async (_url: URL, _init: RequestInit) => {
    const answer = answers.shift();
    if (!answer) throw new Error('Unexpected call');
    const edits = Array.isArray(answer)
      ? answer
      : [
          {
            index: answer === 'readonly' ? 1 : 0,
            before: answer === 'invalid' ? 'missing' : 'q*2',
            after: answer === 'throws' ? 'bad()' : answer === 'constant' ? '16' : 'q*' + answer,
          },
        ];
    const content = JSON.stringify({
      summary: 'Pricing mismatch',
      edits: edits.map((edit) => ({ ...edit, reason: 'Correct the unit price' })),
      probe: 'assert(true)',
      verified: true,
    });
    return Response.json({ choices: [{ message: { content } }] });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
describe('read-only original checks', () => {
  it('produces an executable Node test with project-relative, encoded module paths', () => {
    const { root } = fixture();
    const path = 'price #1.mjs';
    writeFileSync(join(root, path), scope.text);
    const { spec } = generate(targets([{ ...scope, path }])[0], [
      { args: '[4]', expected: '8' },
      { args: '[0]', expected: '0' },
    ]);
    const file = join(root, 'generated.test.mjs');
    writeFileSync(file, spec);
    const output = execFileSync(process.execPath, ['--test', '--test-reporter=tap', file], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(output).toContain('# pass 2');
  }, 15000);
  const input = {
    files: [{ ...scope, editable: false }],
    workspace: req.workspace,
    report: req.report,
    baselineProbe: generate(targets([scope])[0], [{ args: '[4]', expected: '16' }]).probe,
  };

  it(
    'tests unchanged read-only files, and uses the generated probe for a real verified repair',
    { timeout: 25000 },
    async () => {
      const { assistant, path, original, confirm } = fixture();
      const fetch = provider(4);
      const first = await assistant.diagnose(input);
      expect(first.baseline?.status, first.baseline?.message).toBe('failed');
      expect(first.plan).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
      expect(readFileSync(path, 'utf8')).toBe(original);
      const result = await assistant.diagnose({
        ...req,
        repair: { probe: input.baselineProbe, attempts: 1 },
      });
      expect(result.repair?.verified?.after.status).toBe('passed');
      expect(fetch).toHaveBeenCalledOnce();
      expect(readFileSync(path, 'utf8')).toBe(original);
    },
  );

  it('rejects mixed requests and stale originals without sending code or leaving a pending edit', async () => {
    const { assistant, path } = fixture();
    const fetch = provider();
    for (const extra of [
      { replacements: [] },
      { connection: req.connection },
      { repair: req.repair },
      { baselineProbe: '' },
      { baselineProbe: '1'.repeat(8001) },
    ])
      await expect(assistant.diagnose({ ...input, ...extra })).rejects.toThrow();
    writeFileSync(path, 'stale');
    await expect(assistant.diagnose(input)).rejects.toThrow(/changed/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('private control for automated repairs', () => {
  const guard = "import {price} from 'r0/price'; /* PRIVATE_CASE */ assert(price(0)===0);";
  const checked = { ...req, repair: { ...req.repair!, guard } };
  it('stops on a failing control before sharing anything and rejects invalid checks', async () => {
    const { assistant } = fixture();
    const fetch = provider();
    for (const value of ['', 'x'.repeat(8001), '\0', req.repair!.probe, 1, null]) {
      await expect(
        assistant.diagnose({ ...checked, repair: { ...checked.repair, guard: value as string } }),
      ).rejects.toThrow();
    }
    const result = await assistant.diagnose({
      ...checked,
      repair: { ...checked.repair, guard: guard.replace('===0', '===3') },
    });
    expect(result.repair?.guard).toEqual({ original: 'failed' });
    expect(result.plan).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  }, 20000);
  it('discards an overfitted constant answer without revealing the private case or retrying', async () => {
    const { assistant, confirm, path, original } = fixture();
    const fetch = provider('constant', 4);
    const result = await assistant.diagnose(checked);
    expect(result.repair?.attempts[0].outcome.status).toBe('passed');
    expect(result.repair?.guard).toEqual({ original: 'passed', proposal: 'failed' });
    expect(result.plan).toBeUndefined();
    expect(result.repair?.verified).toBeUndefined();
    expect(result.notice).toContain('private check');
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(fetch.mock.calls)).not.toContain('PRIVATE_CASE');
    expect(JSON.stringify(result)).not.toContain('PRIVATE_CASE');
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(confirm).not.toHaveBeenCalled();
  }, 20000);
  it('checks the same guard again when re-verifying, retaining the separate approval step', async () => {
    const { assistant, confirm, path, original } = fixture();
    const fetch = provider(3, 4);
    const checks = vi.spyOn(await import('../main/assistant/verify.js'), 'verify');
    const result = await assistant.diagnose(checked);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(fetch.mock.calls)).not.toContain('PRIVATE_CASE');
    expect(result.repair?.guard).toEqual({ original: 'passed', proposal: 'passed' });
    expect(result.repair?.verified).toBeDefined();
    const id = result.plan!.id;
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(confirm).not.toHaveBeenCalled();
    const rechecked = await assistant.verify(id, req.repair!.probe);
    expect(rechecked.after.status).toBe('passed');
    expect(checks.mock.calls.map((call) => call[1])).toEqual([
      req.repair!.probe,
      req.repair!.probe,
      guard,
      req.repair!.probe,
      guard,
    ]);
    expect(await assistant.write(id, false)).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(readFileSync(path, 'utf8')).toContain('q*4');
  }, 25000);
});

describe('fixed-probe repair', () => {
  const conditional =
    "import {price} from 'r0/price'; assert(price(0)===0); if(price(4)!==null) assert(price(4)===16);";
  it('stops for probe review when a repair skips the failing case', async () => {
    const { assistant, path, original } = fixture();
    const fetch = provider([{ index: 0, before: 'q*2', after: 'q===0 ? 0 : null' }], 4);
    const result = await assistant.diagnose({ ...req, repair: { attempts: 2, probe: conditional } });
    expect(result.repair?.baseline.message).toBe('Assertion 2 failed.');
    expect(result.repair?.attempts[0].outcome).toMatchObject({ status: 'error', coverageLost: true });
    expect(result.notice).toMatch(/skipped the failing assertion/);
    expect(result.repair?.verified).toBeUndefined();
    expect(result.plan).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    expect(readFileSync(path, 'utf8')).toBe(original);
  });
  it('revokes an earlier verification when a manual rerun skips the failing case', async () => {
    const { assistant, confirm, path, original } = fixture();
    const { plan } = await assistant.diagnose({
      workspace: req.workspace,
      report: req.report,
      files: [scope],
      replacements: [{ index: 0, text: scope.text.replace('q*2', 'q===0 ? 0 : null') }],
    });
    const id = plan!.id;
    const first = await assistant.verify(id, "import {price} from 'r0/price'; assert(price(4)===null);");
    expect(first.after.status).toBe('passed');
    const rerun = await assistant.verify(id, conditional);
    expect(rerun.after).toMatchObject({ status: 'error', coverageLost: true });
    await expect(assistant.write(id, false)).rejects.toThrow(/regression check/);
    expect(confirm).not.toHaveBeenCalled();
    expect(readFileSync(path, 'utf8')).toBe(original);
  });
  it('reproduces before sending, retries with minimal feedback and only stages a verified fix', async () => {
    const { assistant, path, original, root, confirm } = fixture();
    const fetch = provider(3, 4);
    const result = await assistant.diagnose(req);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.repair?.attempts.map((x) => x.outcome.status)).toEqual(['failed', 'passed']);
    expect(result.repair?.verified?.before.status).toBe('failed');
    expect(result.plan?.changes[0].revision).toContain('q*4');
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(confirm).not.toHaveBeenCalled();
    for (const [i, [, init]] of fetch.mock.calls.entries()) {
      const body = String(init.body);
      for (const hidden of [
        root,
        'private-key',
        'hidden-marker',
        'assert(true)',
        'diagnostics',
        'Assertion 1 failed',
      ])
        expect(body).not.toContain(hidden);
      const sent = JSON.parse(JSON.parse(body).messages[1].content);
      expect(sent.probe).toEqual(req.repair?.probe);
      expect(sent.files[0].text).toEqual(scope.text);
      expect(sent.previous).toEqual(
        i ? { status: 'failed', edits: [{ index: 0, before: 'q*2', after: 'q*3' }] } : undefined,
      );
    }
    const id = result.plan!.id;
    await expect(assistant.verify(id, 'assert(true)')).rejects.toThrow(/Invalid verification/);
    confirm.mockResolvedValueOnce(false);
    expect(await assistant.write(id, false)).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(await assistant.write(id, false)).toBe(true);
    expect(readFileSync(path, 'utf8')).toContain('q*4');
    expect(await assistant.write('shop', true)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(original);
  });
  it('makes zero model calls for passing, unexercised or unexecutable originals', async () => {
    const { assistant } = fixture();
    const fetch = provider();
    for (const probe of [
      "import {price} from 'r0/price'; assert(price(2)===4)",
      'assert(false)',
      "import 'r0/missing'; assert(false)",
      "import 'r0/price'; throw new Error('no')",
    ]) {
      const result = await assistant.diagnose({ ...req, repair: { attempts: 2, probe } });
      expect(result.repair?.attempts).toEqual([]);
      expect(result.plan).toBeUndefined();
      expect(result.notice).toContain('No model');
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects invalid budgets, malformed probes, no editable scope or mixed output modes', async () => {
    const { assistant } = fixture();
    const fetch = provider();
    const options = [
      ...[0, 4, 1.5, NaN].map((attempts) => ({ ...req, repair: { ...req.repair!, attempts } })),
      ...['', ' ', 'x'.repeat(8001), '\0'].map((probe) => ({ ...req, repair: { attempts: 1, probe } })),
      { ...req, files: [{ ...scope, editable: false }] },
      { ...req, replacements: [{ index: 0, text: 'new' }] },
      { ...req, connection: undefined },
      { ...req, repair: null as unknown as DiagnosisRequest['repair'] },
    ];
    for (const option of options) await expect(assistant.diagnose(option)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['readonly', 'invalid'] as const)('stops on %s edits', async (answer) => {
    const { assistant } = fixture();
    const fetch = provider(answer, 4);
    const result = await assistant.diagnose(req);
    expect(result.plan).toBeUndefined();
    expect(result.repair?.verified).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('discards attempts on repeated proposals and exhaustion, even if the model claims success', async () => {
    const { assistant, confirm } = fixture();
    const fetch = provider(3, 3, 'throws', 5);
    const repeated = await assistant.diagnose(req);
    expect(repeated.notice).toMatch(/repeat/);
    expect(repeated.plan).toBeUndefined();
    const exhausted = await assistant.diagnose({ ...req, repair: { ...req.repair!, attempts: 2 } });
    expect(exhausted.notice).toMatch(/limit/);
    expect(exhausted.plan).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(confirm).not.toHaveBeenCalled();
  });
  it('stops before a third request when different replacements stage identical files', async () => {
    const { assistant } = fixture();
    const fetch = provider(3, [{ index: 0, before: 'return q*2', after: 'return q*3' }], 4);
    const result = await assistant.diagnose(req);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.notice).toMatch(/repeated a previous proposal/);
    expect(result.repair?.attempts.map((x) => x.outcome.status)).toEqual(['failed', 'error']);
    expect(result.plan).toBeUndefined();
  }, 20000);
  it('recognizes a repeated multi-file proposal regardless of edit order', async () => {
    const { assistant, root, original } = fixture();
    const second = { ...scope, path: 'wholesale.js' };
    writeFileSync(join(root, second.path), original);
    const retail = { index: 0, before: 'q*2', after: 'q*3' };
    const wholesale = { index: 1, before: 'q*2', after: 'q*5' };
    const fetch = provider([retail, wholesale], [wholesale, retail], 4);
    const result = await assistant.diagnose({
      ...req,
      files: [scope, second],
      repair: { attempts: 3, probe: "import 'r0/wholesale'; " + req.repair!.probe },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.notice).toMatch(/repeated a previous proposal/);
    expect(result.plan).toBeUndefined();
  }, 20000);
  it('checks file freshness after a model response and before any retry', async () => {
    const { assistant, path } = fixture();
    const fetch = provider(3, 4);
    const send = fetch.getMockImplementation()!;
    fetch.mockImplementationOnce(async (...args) => {
      writeFileSync(path, '// changed');
      return send(...args);
    });
    await expect(assistant.diagnose(req)).rejects.toThrow(/changed/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('cancels during an HTTP request without staging any edit', async () => {
    const { assistant, original, path } = fixture();
    const fetch = provider(4);
    const send = fetch.getMockImplementation()!;
    fetch.mockImplementationOnce(async (...args) => {
      assistant.cancel();
      return send(...args);
    });
    await expect(assistant.diagnose(req)).rejects.toThrow(/cancelled/);
    expect(readFileSync(path, 'utf8')).toEqual(original);
    expect(assistant.busy).toBe(false);
  });
});
describe('isolated project checks', () => {
  it('preserves verification when preflight fails before native confirmation', async () => {
    const { assistant } = fixture();
    provider(4);
    const { plan } = await assistant.diagnose(req);
    const permission = vi.fn(async () => true);
    await expect(assistant.checkProject(plan!.id, 'bad image', 'node', permission)).rejects.toThrow(
      /Docker image/,
    );
    expect(permission).not.toHaveBeenCalled();
    expect(await assistant.write(plan!.id, false)).toBe(true);
  });
  it('keeps a verified proposal applicable when the initial project check is declined', async () => {
    const { assistant } = fixture();
    provider(4);
    const { plan } = await assistant.diagnose(req);
    const id = plan!.id;
    vi.spyOn(projects, 'projectChecks').mockImplementationOnce(
      async (_session, _changes, _image, _suite, _signal, consent) => {
        expect(await consent('Run project checks?')).toBe(false);
        return null;
      },
    );
    expect(await assistant.checkProject(id, 'node:24', 'node', async () => false)).toBeNull();
    expect(await assistant.write(id, false)).toBe(true);
  });
  it('blocks writes after an approved runner error until a project rerun passes', async () => {
    const { assistant, confirm, path, original } = fixture();
    provider(4);
    const { plan, repair } = await assistant.diagnose({ ...req, repair: { ...req.repair!, attempts: 1 } });
    expect(
      repair?.attempts.map(({ outcome }) => outcome.status),
      JSON.stringify(repair),
    ).toEqual(['passed']);
    const id = plan!.id;
    const passed = { status: 'passed' as const, code: 0, truncated: false, output: 'ok' };
    const result = {
      image: 'fixture',
      suite: 'node' as const,
      count: 1,
      excluded: 0,
      before: passed,
      after: passed,
    };
    vi.spyOn(projects, 'projectChecks')
      .mockResolvedValueOnce(result)
      .mockImplementationOnce(async (_session, _changes, _image, _suite, _signal, consent) => {
        expect(await consent('Run project checks?')).toBe(true);
        throw new Error('Project check exceeded the log limit.');
      })
      .mockRejectedValueOnce(new Error('Docker unavailable.'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(result);
    const check = (approved = true) => assistant.checkProject(id, 'node:24', 'node', async () => approved);
    await check();
    expect(await check()).toEqual({ interrupted: 'Project check exceeded the log limit.' });
    await expect(assistant.write(id, false)).rejects.toThrow(/project check/);
    await assistant.verify(id, req.repair!.probe);
    await expect(check()).rejects.toThrow(/Docker unavailable/);
    expect(await check(false)).toBeNull();
    await expect(assistant.write(id, false)).rejects.toThrow(/project check/);
    expect(confirm).not.toHaveBeenCalled();
    expect(readFileSync(path, 'utf8')).toBe(original);
    await check();
    expect(await assistant.write(id, false)).toBe(true);
    expect(readFileSync(path, 'utf8')).toContain('q*4');
  });
  it('requires successful verification, rejects stale tokens and blocks applying after a failed project run', async () => {
    const { assistant, confirm } = fixture();
    const run = vi.spyOn(projects, 'projectChecks');
    const permission = vi.fn(async () => true);
    await expect(assistant.checkProject('unknown', 'node:24', 'node', permission)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    provider(4);
    const { plan } = await assistant.diagnose(req);
    const id = plan!.id;
    const after = { status: 'failed' as const, code: 1, truncated: false, output: 'fail' };
    const result = { image: 'fixture', suite: 'node' as const, count: 1, excluded: 0, before: after, after };
    run
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...result, after: { ...after, status: 'passed', code: 0 } });
    await assistant.checkProject(id, 'node:24', 'node', permission);
    await expect(assistant.write(id, false)).rejects.toThrow(/project check failed/);
    await assistant.checkProject(id, 'node:24', 'node', permission);
    await expect(assistant.write(id, false)).rejects.toThrow(/project check failed/);
    expect(confirm).not.toHaveBeenCalled();
    await assistant.checkProject(id, 'node:24', 'node', permission);
    expect(await assistant.write(id, false)).toBe(true);
  });
  it('keeps tokenizer tests and tokenization folders in both snapshots without reading credential files', async () => {
    const source: Record<string, string> = {
      'parser.test.js': '// passing test',
      'tokenizer.test.js': 'throw new Error("regression")',
      'tokenization/tokenize.ts': 'export const split = (s: string) => s.split(" ");',
    };
    const excluded = [
      'credentials.json',
      'accessToken.json',
      'auth-token.js',
      'tokenizer.secret.js',
      'tokenizer-token.ts',
      'token.json',
    ];
    const read: string[] = [];
    const session = {
      query: async (q: { type: string; dir: string; path: string }) => {
        if (q.type === 'list') {
          if (q.dir === 'tokenization') return [{ path: 'tokenization/tokenize.ts' }];
          if (q.dir) throw new Error('Read excluded directory');
          return [
            ...['parser.test.js', 'tokenizer.test.js', ...excluded].map((path) => ({ path })),
            { directory: true, path: 'tokenization' },
            { directory: true, path: 'secrets' },
          ];
        }
        read.push(q.path);
        return [source[q.path]];
      },
    } as unknown as Session;
    const result = await projectSnapshot(session, [], new AbortController().signal);
    expect(read).toEqual(Object.keys(source));
    expect(Object.fromEntries(result.before)).toEqual(source);
    expect(result.after).toEqual(result.before);
    expect(result.excluded).toBe(excluded.length + 1);
  });
  it('checks the 50,000 line snapshot limit on a short final page and the proposal', async () => {
    let count = 50000;
    const session = {
      query: async (q: { type: string; start: number; count: number }) =>
        q.type === 'list' ? [{ path: 'large.js' }] : Array(Math.min(q.count, count - q.start + 1)).fill('a'),
    } as unknown as Session;
    const run = (changes: Parameters<typeof projectSnapshot>[1] = []) =>
      projectSnapshot(session, changes, new AbortController().signal);
    const { before } = await run();
    const text = before[0][1];
    expect(text.split('\n')).toHaveLength(count);
    await expect(run([{ file: 'large.js', before: text, after: text + '\nb' }])).rejects.toThrow(/50,000/);
    count++;
    await expect(run()).rejects.toThrow(/50,000/);
  });
  it('limits file selection and Docker arguments', () => {
    for (const name of [
      '.env.js',
      'src/.secret.js',
      'src/secret.json',
      'x/credentials.json',
      'src/token.js',
      '../src.js',
      'src\\index.ts',
      'node_modules/index.js',
      'sample.pem',
      'README.md',
    ])
      expect(eligible(name)).toBe(false);
    expect(eligible('src/checkout.test.ts')).toBe(true);
    const args = containerArgs('sha256:xyz', 'auri-test', 'node');
    for (const [flag, value] of [
      ['--pull', 'never'],
      ['--network', 'none'],
      ['--cap-drop', 'ALL'],
      ['--user', '65534:65534'],
      ['--memory', '512m'],
      ['--security-opt', 'no-new-privileges'],
    ])
      expect(args[args.indexOf(flag) + 1]).toBe(value);
    for (const flag of ['--mount', '-v', '--privileged', '--device']) expect(args).not.toContain(flag);
    expect(args.slice(-2)).toEqual(['node', '--test']);
    expect(args).toContain('--read-only');
  });
  it('refuses paths and user-supplied commands', async () => {
    const consent = vi.fn();
    for (const [image, command] of [
      ['--privileged', 'node'],
      ['bad image', 'node'],
      ['x:1', '__proto__'],
      ['x:1', 'node --eval'],
    ]) {
      await expect(
        projectChecks({} as Session, [], image, command as 'node', new AbortController().signal, consent),
      ).rejects.toThrow(/Docker image/);
    }
    expect(consent).not.toHaveBeenCalled();
  });
  const image = process.env.YGGDRASIL_TEST_IMAGE;
  if (image)
    it('runs real offline Linux project tests only after consent in an installed image', async () => {
      const content: Record<string, string> = {
        'price.js': 'export function price(q){return q*2}',
        'price.test.js': `import {price} from './price.js';
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        assert.equal(fs.existsSync('credentials.json'),false);
        assert.equal(process.getuid(),65534);
        assert.equal(price(4),16);`,
        'credentials.json': 'do-not-copy',
        'package.json': '{"type":"module"}',
      };
      const session = {
        query: async ({ type, path }: { type: string; path: string }) =>
          type === 'list'
            ? Object.keys(content).map((path) => ({ path, directory: false }))
            : content[path].split('\n'),
      } as unknown as Session;
      const changes = [
        { file: 'price.js', before: content['price.js'], after: 'export function price(q){return q*4}' },
      ] as Change[];
      const consent = vi.fn(async () => false);
      const run = () => projectChecks(session, changes, image, 'node', new AbortController().signal, consent);
      expect(await run()).toBeNull();
      consent.mockResolvedValue(true);
      const result = await run();
      expect(result?.count).toBe(3);
      expect(result?.before.status, result?.before.output).toBe('failed');
      expect(result?.after.status, result?.after.output).toBe('passed');
    }, 60000);
});

it('requires approval for synchronous Promise data and revokes it on a forbidden probe', async () => {
  const { assistant, confirm, path, original } = fixture();
  const { plan } = await assistant.diagnose({
    workspace: req.workspace,
    files: [scope],
    report: req.report,
    replacements: [{ index: 0, text: scope.text.replace('q*2', '({Promise:q*4}).Promise') }],
  });
  const id = plan!.id;
  const probe = "import {price} from 'r0/price'; assert('__auri' + price(4) === '__auri16');";
  expect(await assistant.verify(id, probe)).toMatchObject({
    before: { status: 'failed' },
    after: { status: 'passed' },
  });
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce(false);
  expect(await assistant.write(id, false)).toBe(false);
  expect((await assistant.verify(id, probe + 'Promise.resolve(1);')).after.status).toBe('error');
  await expect(assistant.write(id, false)).rejects.toThrow(/regression check/);
  expect(confirm).toHaveBeenCalledOnce();
  expect(readFileSync(path, 'utf8')).toBe(original);
});

it.each([
  'Promise.resolve(8);',
  'Promise.reject("broken");',
  'async function init(){throw Error("broken")} init();',
])('never authorizes a proposal with unsupported initialization: %s', async (initializer) => {
  const { assistant, confirm, path, original } = fixture();
  const { plan } = await assistant.diagnose({
    workspace: req.workspace,
    files: [scope],
    report: req.report,
    replacements: [{ index: 0, text: scope.text.replace('q*2', 'q*4') + '\n' + initializer }],
  });
  const id = plan!.id;
  const result = await assistant.verify(id, req.repair!.probe);
  expect(result).toMatchObject({ before: { status: 'failed' }, after: { status: 'error' } });
  await expect(assistant.write(id, false)).rejects.toThrow(/regression check/);
  expect(confirm).not.toHaveBeenCalled();
  expect(readFileSync(path, 'utf8')).toBe(original);
});

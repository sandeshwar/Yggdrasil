// @vitest-environment node
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentFeed } from '../main/feed';
import type { FeedSession } from '../main/coordination';
import { WorkspaceIndex } from '../main/core/index';
import type { FeedAction, PlanAccess, PlanSnapshot, SharedDecision } from '../shared/live';
import type { Query } from '../shared/platform';

const workspace = 'primary';
let root: string, endpoint: string, baseRevision: string, elapsed: number, revision: number;
let index: WorkspaceIndex, feed: AgentFeed, current: FeedSession | undefined;
let approval: SharedDecision, hidden: SharedDecision;
const action = (req: FeedAction) => feed.request({ workspace, ...req });
async function issue(actor: string, plans?: PlanAccess, decisions?: SharedDecision[]) {
  return (await action({ kind: 'issue', actor, plans, decisions })).credential!.token;
}
function post(token: string, payload: unknown, headers: Record<string, string> = {}) {
  return fetch(endpoint.replace('/events', '/coordinate'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers },
    body: JSON.stringify(payload),
  });
}
async function success(token: string, payload: unknown) {
  const result = await post(token, payload);
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  return result.json();
}
async function refused(token: string, payload: unknown, status: number) {
  const result = await post(token, payload);
  expect(result.status).toBe(status);
  expect(await result.text()).toBe('');
}
const plans = { action: 'plans' };
const decisions = { action: 'decisions' };
const propose = (paths: string[], id?: string) => ({
  action: 'submit',
  baseRevision,
  intent: 'Update totals',
  paths,
  id,
});
const save = (title: string, path: string) => {
  const refs = [{ path, line: 1 }];
  const [entry] = index.recall({
    type: 'recall',
    workspace,
    action: 'save',
    draft: { title, note: 'Approved sentence.\nPRIVATE BODY', refs },
  });
  return { id: entry.id, summary: title, refs };
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'agent-plans-'));
  writeFileSync(
    join(root, 'app.ts'),
    "import { price } from './cart'; import './private'; export const total=price;",
  );
  writeFileSync(join(root, 'cart.ts'), 'export const price=1; // PRIVATE SOURCE');
  writeFileSync(join(root, 'private.ts'), 'export const secret=2;');
  writeFileSync(join(root, '.gitignore'), 'ignored.ts\n');
  writeFileSync(join(root, 'ignored.ts'), 'PRIVATE FILE');
  const key = randomBytes(32);
  const database = join(root, 'cache.sqlite');
  index = new WorkspaceIndex(root, database, key);
  index.refresh();
  approval = save('Preserve public API', 'cart.ts');
  hidden = save('PRIVATE DECISION', 'private.ts');
  index.close();
  index = new WorkspaceIndex(root, database, key);
  index.refresh();
  elapsed = 0;
  revision = 1;
  current = {
    project: { id: workspace, name: workspace, location: root },
    get indexRevision() {
      return revision;
    },
    status: () => ({ id: workspace, enabled: true, limited: false, watching: 1 }),
    checkGeneration: async () => {},
    async query(input: unknown) {
      const q = input as Query;
      switch (q.type) {
        case 'recall':
          expect(q).toEqual({ type: 'recall', workspace, action: 'list' });
          return index.recall(q);
        case 'detail':
          return index.detail(q.path);
        case 'fileVersion':
          return createHash('sha256').update(index.readSource(q.path)).digest('hex');
        default:
          throw new Error('Unexpected worker query');
      }
    },
  };
  feed = new AgentFeed(
    vi.fn(),
    () => elapsed,
    () => current,
  );
  const started = await action({ kind: 'start' });
  endpoint = started.endpoint!;
  baseRevision = started.coordination!.baseRevision;
});
afterEach(() => {
  feed.close();
  index.close();
  rmSync(root, { recursive: true, force: true });
});

it('requires explicit grants and returns only selected summaries and pinned citations from protected memory', async () => {
  const events = await issue('Events');
  await refused(events, decisions, 403);
  await refused(events, plans, 403);
  const excerpt = { ...approval, summary: 'Approved sentence.' };
  const token = await issue('Knowledge', undefined, [excerpt]);
  expect(await success(token, decisions)).toEqual({ decisions: [excerpt] });
  expect(await success(token, { ...decisions, ids: [hidden.id, randomUUID()] })).toEqual({ decisions: [] });
  await refused(token, plans, 403);
  await refused(token, { ...decisions, scope: 'cases' }, 400);
  await refused(token, { action: 'delete', id: hidden.id }, 403);
  expect(JSON.stringify(await action({ kind: 'status' }))).not.toContain(excerpt.summary);
  expect((await action({ kind: 'snapshot' })).events).toEqual([]);
  await action({ kind: 'unshare', actor: 'Knowledge', id: approval.id });
  await refused(token, decisions, 403);
  expect(index.recall({ type: 'recall', action: 'list', workspace })).toHaveLength(2);
});

it('refuses fabricated consent, stale previews and dangerous text before issuing a key', async () => {
  for (const d of [
    { ...approval, id: randomUUID() },
    { ...approval, summary: 'Not in the note' },
    { ...approval, refs: [{ path: 'app.ts', line: 1 }] },
    { ...approval, refs: [{ path: 'cart.ts', line: 99 }] },
    save('token=PRIVATE', 'cart.ts'),
    save('unsafe\u2060text', 'cart.ts'),
  ])
    await expect(issue('Bot', undefined, [d])).rejects.toThrow(/permissions/);
  writeFileSync(join(root, 'cart.ts'), 'changed');
  await expect(issue('Bot', undefined, [approval])).rejects.toThrow(/permissions/);
  expect((await action({ kind: 'snapshot' })).agents).toEqual([]);
});

it('omits changed, redirected, missing or deleted decisions without exposing the other entries', async () => {
  const token = await issue('Bot', undefined, [approval, hidden]);
  const path = join(root, 'cart.ts');
  renameSync(path, join(root, 'old.ts'));
  symlinkSync(join(root, 'private.ts'), path);
  expect(await success(token, decisions)).toEqual({ decisions: [hidden] });
  index.refresh();
  expect(await success(token, decisions)).toEqual({ decisions: [hidden] });
  index.recall({ type: 'recall', workspace, action: 'delete', id: hidden.id });
  expect(await success(token, decisions)).toEqual({ decisions: [] });
});

it('does not disclose during a stale read, worker failure or same-ID session replacement', async () => {
  const token = await issue('Reader', undefined, [approval]);
  const original = current!;
  const check = vi.spyOn(original, 'checkGeneration');
  check.mockRejectedValueOnce(new Error('PRIVATE DETAIL ' + root));
  await refused(token, decisions, 409);
  check.mockImplementationOnce(async () => {
    revision++;
  });
  await refused(token, decisions, 409);
  check.mockImplementationOnce(async () => {
    current = { ...original };
  });
  await refused(token, decisions, 409);
  current = undefined;
  await refused(token, decisions, 409);
  current = original;
  expect(await success(token, decisions)).toEqual({ decisions: [approval] });
});

it('discards a pending response on removal and sheds concurrent work without affecting event delivery', async () => {
  const token = await issue('Reader', 'submit', [approval]);
  let started!: () => void, release!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(current!, 'checkGeneration').mockImplementationOnce(() => {
    started();
    return gate;
  });
  const pending = post(token, decisions);
  await running;
  try {
    await refused(token, plans, 429);
    expect(
      (
        await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
          body: JSON.stringify({ action: 'note', outcome: 'ok', summary: 'Ready' }),
        })
      ).status,
    ).toBe(204);
    feed.forget(approval.id);
  } finally {
    release();
  }
  const result = await pending;
  expect(result.status).toBe(401);
  expect(await result.text()).toBe('');
  await refused(token, decisions, 403);
  expect((await success(token, plans)).plans).toEqual([]);
});

it('warns before edits on exact paths and separate direct imports, without disclosing unplanned dependencies', async () => {
  const a = await issue('One', 'submit'),
    b = await issue('Two', 'submit'),
    observer = await issue('Observer', 'view');
  await refused(observer, propose(['app.ts']), 403);
  await refused(a, decisions, 403);
  await success(a, propose(['app.ts', 'cart.ts']));
  const response: PlanSnapshot = await success(b, propose(['cart.ts']));
  expect(response.overlaps).toEqual([{ path: 'cart.ts', actors: ['One', 'Two'] }]);
  expect(response.dependencies).toEqual([{ from: 'app.ts', to: 'cart.ts' }]);
  expect(response.plans.map((p) => p.actor)).toEqual(['One', 'Two']);
  expect(JSON.stringify(response)).not.toMatch(/private|PRIVATE|specifier|token|version/);
  expect(await success(observer, plans)).toEqual(response);
  expect((await action({ kind: 'snapshot' })).coordination).toEqual(response);
  expect((await action({ kind: 'snapshot' })).events).toEqual([]);
  await refused(b, { action: 'disconnect', id: response.plans[0].id }, 409);
  await success(b, { action: 'disconnect', id: response.plans[1].id });
  expect(await success(observer, plans)).toMatchObject({ overlaps: [], dependencies: [] });
  await action({ kind: 'revoke', actor: 'One' });
  await refused(a, plans, 401);
  expect((await success(observer, plans)).plans).toEqual([]);
});

it('rotates the plan ID, rejects stale renewals and expires after five minutes even before timers fire', async () => {
  const token = await issue('Writer', 'submit');
  const first = (await success(token, propose(['cart.ts']))).plans[0];
  elapsed = 290000;
  const renew = { action: 'renew', id: first.id, baseRevision };
  const next = (await success(token, renew)).plans[0];
  expect(next.id).not.toEqual(first.id);
  await refused(token, renew, 409);
  await refused(token, propose(['app.ts']), 409);
  elapsed = 300000;
  expect((await success(token, plans)).plans).toHaveLength(1);
  revision++;
  await refused(token, { ...renew, id: next.id }, 409);
  const changed = await success(token, plans);
  expect(changed.partial).toBe(true);
  baseRevision = changed.baseRevision;
  await refused(token, { ...renew, id: next.id, baseRevision }, 409);
  const replacement = await success(token, propose(['app.ts'], next.id));
  expect(replacement.plans).toMatchObject([{ actor: 'Writer', paths: ['app.ts'] }]);
  elapsed += 300000;
  expect((await action({ kind: 'snapshot' })).coordination!.plans).toEqual([]);
  await refused(token, { action: 'renew', id: replacement.plans[0].id, baseRevision }, 409);
});

it('rejects malformed, out-of-scope, oversized or forged requests and checks files before renewal', async () => {
  const token = await issue('Writer', 'submit');
  const valid = propose(['cart.ts']);
  for (const patch of [
    { actor: 'Other' },
    { intent: 'token=' + token },
    { workspace: 'other' },
    { expires: 1 },
    { intent: 'x\u202ex' },
    { intent: ' ' },
    { baseRevision: 3 },
    { paths: ['../cart.ts'] },
    { paths: ['.env'] },
    { paths: ['.git/config'] },
    { paths: ['/etc/passwd'] },
    { paths: ['cart.ts', 'cart.ts'] },
    { paths: Array.from({ length: 65 }, (_, i) => i + '.ts') },
    { paths: [] },
  ])
    await refused(token, { ...valid, ...patch }, 400);
  await refused(token, propose(['ignored.ts']), 409);
  await refused(token, propose(['missing.ts']), 409);
  await refused(token, { ...valid, intent: 'x'.repeat(8192) }, 413);
  expect((await post(token, valid, { origin: 'http://localhost' })).status).toBe(403);
  expect((await success(token, plans)).plans).toEqual([]);
  const { id } = (await success(token, valid)).plans[0];
  writeFileSync(join(root, 'cart.ts'), 'changed');
  await refused(token, { action: 'renew', baseRevision, id }, 409);
  await action({ kind: 'stop' });
  const started = await action({ kind: 'start' });
  endpoint = started.endpoint!;
  expect(started.coordination!.plans).toEqual([]);
  await refused(token, plans, 401);
});

it('runs the standalone client directly on loopback and refuses redirects, large input and credential leaks', async () => {
  const token = await issue('Client', 'submit', [approval]);
  let forwarded = 0;
  const proxy = createServer((req, res) => {
    forwarded++;
    res.writeHead(302, { Location: endpoint });
    res.end('PRIVATE DETAIL');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  try {
    const address = proxy.address();
    if (!address || typeof address === 'string') throw new Error();
    const url = 'http://127.0.0.1:' + address.port;
    async function send(input: string, feedUrl = endpoint) {
      const child = spawn(process.execPath, ['scripts/agent-coordinate.mjs'], {
        env: {
          ...process.env,
          NODE_USE_ENV_PROXY: '1',
          HTTP_PROXY: url,
          NO_PROXY: '',
          YGGDRASIL_FEED: feedUrl,
          YGGDRASIL_TOKEN: token,
        },
      });
      const exit = once(child, 'close');
      let stdout = '',
        stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.stdin.end(input);
      const [code] = await exit;
      expect(stdout + stderr).not.toContain(token);
      expect(stderr).not.toContain('PRIVATE');
      return { code, stdout };
    }
    const result = await send(JSON.stringify(decisions));
    expect(JSON.parse(result.stdout)).toEqual({ decisions: [approval] });
    const sent = await send(JSON.stringify(propose(['cart.ts'])));
    expect(JSON.parse(sent.stdout).plans).toMatchObject([{ actor: 'Client' }]);
    expect(await send('x'.repeat(8193))).toEqual({ code: 1, stdout: '' });
    expect(await send('{}', 'http://example.com:1234/v1/events')).toEqual({ code: 1, stdout: '' });
    expect(forwarded).toBe(0);
    expect(await send('{}', url + '/v1/events')).toEqual({ code: 1, stdout: '' });
    expect(forwarded).toBe(1);
  } finally {
    proxy.close();
  }
}, 20000);

it('counts distinct import pairs before applying the dependency limit', async () => {
  writeFileSync(join(root, 'app.ts'), "import './cart';\n".repeat(32) + "import './private';");
  index.refresh();
  const a = await issue('Libraries', 'submit');
  const b = await issue('Consumer', 'submit');
  await success(a, propose(['cart.ts', 'private.ts']));
  const board: PlanSnapshot = await success(b, propose(['app.ts']));
  expect(board.dependencies).toEqual([
    { from: 'app.ts', to: 'cart.ts' },
    { from: 'app.ts', to: 'private.ts' },
  ]);
  expect(board.partial).toBe(false);
});

it('marks desktop dependency evidence incomplete while indexing or after a failed reconciliation', async () => {
  const token = await issue('Library', 'submit');
  await success(token, propose(['cart.ts']));
  const healthy = current!.status();
  const status = vi.spyOn(current!, 'status');
  for (const state of [{ updating: true }, { error: 'PRIVATE monitor error' }]) {
    status.mockReturnValue({ ...healthy, ...state });
    const snapshot = await action({ kind: 'snapshot' });
    expect(snapshot.coordination?.partial).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE');
    await refused(token, plans, 409);
  }
  status.mockReturnValue(healthy);
  expect((await action({ kind: 'snapshot' })).coordination?.partial).toBe(false);
});

it.each(['disconnect', 'expire', 'replace'])(
  'recomputes capped conflicts after a writer leaves by %s',
  async (change) => {
    const files = Array.from({ length: 33 }, (_, i) => 'lib' + i + '.ts');
    for (const file of files) writeFileSync(join(root, file), 'export const x=1;');
    writeFileSync(join(root, 'app.ts'), files.map((f) => "import './" + f.slice(0, -3) + "';").join('\n'));
    index.refresh();
    const leading = await issue('First', 'submit');
    const last = await issue('Last', 'submit');
    const consumer = await issue('Consumer', 'submit');
    const { id } = (await success(leading, propose(files.slice(0, 32)))).plans[0];
    elapsed = 10000;
    await success(last, propose([files[32]]));
    const crowded = await success(consumer, propose(['app.ts']));
    expect(crowded.dependencies).toHaveLength(32);
    expect(crowded.partial).toBe(true);
    if (change === 'expire') elapsed = 300000;
    else if (change === 'replace') await success(leading, propose(['private.ts'], id));
    else await success(leading, { action: 'disconnect', id });
    const current = await success(consumer, plans);
    expect(current.dependencies).toEqual([{ from: 'app.ts', to: files[32] }]);
    expect(current.partial).toBe(false);
  },
);

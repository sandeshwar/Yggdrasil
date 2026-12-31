// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StaticModel } from 'mini-semantic-search';
import { WorkspaceIndex } from '../main/core/index.js';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { validate } from '../main/validation.js';
import { research } from '../renderer/assistant/agent.js';
import { SemanticIndex, terms } from '../shared/meaning.js';
import { inquire } from '../main/assistant/inquiry.js';
import type { Session } from '../main/session.js';
import type { Platform } from '../shared/platform.js';
import type { InquiryRequest } from '../shared/inquiry.js';

const project = {
  'email/notify.ts': 'export function unsubscribeEmails(){return false;}\n',
  'payment.ts': 'export function price(q:number){ return q*4; }\n',
  'cart.ts': "import {price} from './payment';\nexport function total(q:number){return price(q)}\n",
  'tests/cart.test.ts': "import { total } from '../cart';\ntotal(2)\n",
  'authors.py': 'def author_name():\n    return 3',
};
const temp: string[] = [];
let index: WorkspaceIndex | undefined;
function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(os.tmpdir(), 'repo-memory-')));
  temp.push(root);
  const dir = join(root, 'workspace');
  fs.mkdirSync(join(dir, 'email'), { recursive: true });
  fs.mkdirSync(join(dir, 'tests'));
  for (const [file, text] of Object.entries(project)) fs.writeFileSync(join(dir, file), text);
  function open() {
    index?.close();
    index = new WorkspaceIndex(dir, join(root, 'profile.sqlite'));
    index.refresh();
    return index;
  }
  return { open, dir, db: open() };
}
afterEach(() => {
  vi.unstubAllGlobals();
  index?.close();
  index = undefined;
  for (const root of temp.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('local embedding retrieval and memory', () => {
  it('retrieves code without keyword overlap and respects folder boundaries in both adapters', async () => {
    const { db } = fixture();
    const browser = await MemoryIndex.build({
      name: 'memory',
      skipped: 0,
      files: new Map(Object.entries(project).map(([name, body]) => [name, new Blob([body])])),
    });
    await browser.loadMeanings();
    const query = 'stop receiving newsletters';
    const desktop = db.semantic(query);
    expect(desktop.hits[0]).toMatchObject({
      path: 'email/notify.ts',
      label: 'unsubscribeEmails',
      matched: [],
    });
    expect(browser.execute({ type: 'semantic', query })).toEqual(desktop);
    expect(db.semantic(query, false, 'email').files).toBe(1);
    expect(browser.execute({ type: 'semantic', query, dir: 'tests' })).toEqual(
      db.semantic(query, false, 'tests'),
    );
    expect(db.semantic('unsubscribeEmails', false, 'tests').hits.map((r) => r.path)).not.toContain(
      'email/notify.ts',
    );
    expect(db.semantic('price').hits[0].path).toBe('payment.ts');
    expect(db.semantic('  ').hits).toEqual([]);
  });
  it('applies scope before limiting identifier matches beyond the per-file vector budget', async () => {
    const { open, dir } = fixture();
    const common = 'export function processQueue() {}';
    const source =
      Array.from({ length: 245 }, (_, i) => 'export function handle' + i + '() {}').join('\n') +
      '\n' +
      common;
    const files = new Map<string, Blob>();
    for (let i = 0; i <= 120; i++) {
      const file = i < 120 ? 'a' + i + '.ts' : 'tests/zz.ts';
      const text = i < 120 ? common : source;
      fs.writeFileSync(join(dir, file), text);
      files.set(file, new Blob([text]));
    }
    const db = open();
    const browser = await MemoryIndex.build({ name: 'memory', skipped: 0, files });
    await browser.loadMeanings();
    const item = { path: 'tests/zz.ts', label: 'processQueue', line: 246 };
    expect(db.semantic('processQueue', false, 'tests').hits[0]).toMatchObject(item);
    expect(
      (
        browser.execute({ type: 'semantic', query: 'processQueue', dir: 'tests' }) as ReturnType<
          WorkspaceIndex['semantic']
        >
      ).hits[0],
    ).toMatchObject(item);
  });
  it('splits compound identifiers and marks results as partial until every file is read', async () => {
    expect(terms('HTTPResponsePrice fetch_order')).toEqual(['http', 'response', 'price', 'fetch', 'order']);
    const vectors = new SemanticIndex(await StaticModel.load());
    const symbols = Array.from({ length: 5 }, (_, i) => ({ line: i + 1, name: 'order' + i }));
    const extend = (budget: number) => {
      const read = () => ({ symbols, source: 'x\n'.repeat(5) });
      vectors.extend([], () => ['a.js', 'b.js'], read, { dir: '', limit: 1, text: true, budget });
      return vectors.closest('order');
    };
    expect(extend(-1)).toMatchObject({ partial: true, count: 0 });
    expect(extend(60000).partial).toBe(false);
  });
  it('blends words, comments and names, opens the matching line and counts only the folder', () => {
    const { db, dir, open } = fixture();
    fs.mkdirSync(join(dir, 'src'));
    const write = (path: string, text: string) => fs.writeFileSync(join(dir, path), text);
    write('src/a.ts', '// Set up.\n\nregister({\n  retries: 3, // give up after a flaky upload\n});\n');
    write(
      'src/b.ts',
      '/** Ask the operator for a passphrase without echoing it. */\nexport function prompt2() {}\n',
    );
    for (let i = 0; i < 40; i++) write(`src/upload${i}.ts`, `export const upload${i} = ${i};\n`);
    db.refresh();
    const flaky = db.semantic('flaky upload', false, 'src');
    expect(flaky.hits[0]).toMatchObject({ path: 'src/a.ts', line: 4, kind: 'text' });
    expect(flaky).toMatchObject({ files: 42, partial: false, more: true });
    expect(flaky.hits).toHaveLength(32);
    expect(db.semantic('hidden password entry', false, 'src').hits[0]).toMatchObject({
      path: 'src/b.ts',
      label: 'prompt2',
      line: 2,
    });
    write('mail.ts', 'export function unsubscribeEmails(){ return false }\n');
    db.refresh();
    // The start of the file matches best, but the result names its definition.
    expect(db.semantic('stop receiving newsletters').hits).toContainEqual(
      expect.objectContaining({ path: 'mail.ts', label: 'unsubscribeEmails', matched: [] }),
    );
    expect(db.semantic('banana bread recipe').hits).toEqual([]);
    // Stored vectors are reused, except those of a file that changed.
    write('src/b.ts', 'export function unsubscribeNewsletter() {}\n');
    const read = vi.spyOn(WorkspaceIndex.prototype, 'readSource');
    const again = open();
    const hit = again.find('stop receiving newsletters', 1, 'src').hits[0];
    expect(hit).toMatchObject({ path: 'src/b.ts', label: 'unsubscribeNewsletter' });
    expect(read.mock.calls.length).toBeLessThan(5);
    read.mockRestore();
  });
  it('answers from words while a large project is still being read', () => {
    const { db } = fixture();
    const early = db.find('unsubscribe emails', 5, '', true, -1);
    expect(early).toMatchObject({ partial: true, passages: 0, hits: [{ path: 'email/notify.ts' }] });
    expect(db.find('unsubscribe emails', 5).partial).toBe(false);
  });
  it('refreshes vectors and keeps explicit records across sessions without trusting changed anchors', () => {
    const { db, open, dir } = fixture();
    const q = { type: 'recall', workspace: 'project' } as const;
    const [entry] = db.recall({
      ...q,
      action: 'save',
      draft: {
        title: 'Email unsubscribe',
        note: 'Keep opt-outs separate from the cart.',
        refs: [{ path: 'email/notify.ts', line: 1 }],
      },
    });
    expect(entry.refs[0].state).toBe('current');
    expect(db.semantic('email unsubscribe', true).memories).toContain(entry.id);
    expect(db.semantic('email unsubscribe').memories).toBeUndefined();
    const reopened = open();
    expect(reopened.recall({ ...q, action: 'list' })).toEqual([entry]);
    fs.writeFileSync(join(dir, 'email/notify.ts'), 'export function changedAddress(){}');
    reopened.refresh();
    expect(reopened.semantic('changedAddress').hits[0].label).toBe('changedAddress');
    expect(reopened.recall({ ...q, action: 'list' })[0].refs[0].state).toBe('changed');
    fs.unlinkSync(join(dir, 'email/notify.ts'));
    reopened.refresh();
    expect(reopened.recall({ ...q, action: 'list' })[0].refs[0].state).toBe('missing');
    expect(reopened.recall({ ...q, action: 'delete', id: entry.id })).toEqual([]);
    expect(open().recall({ ...q, action: 'list' })).toEqual([]);
  });
  it('rejects malformed or out-of-scope input', () => {
    const { db } = fixture();
    for (const q of [
      { type: 'semantic', query: 'x', dir: '../other' },
      { type: 'semantic', query: 'string\ncommand' },
      { type: 'semantic', query: 'x', withMemory: 1 },
      {
        type: 'recall',
        workspace: 'p',
        action: 'save',
        draft: { title: 't', note: 'n', refs: [{ path: '../x', line: 1 }] },
      },
      { type: 'recall', workspace: 'p', action: 'delete', id: 'unknown' },
    ])
      expect(() => validate(q)).toThrow();
    expect(() =>
      db.recall({
        type: 'recall',
        workspace: 'p',
        action: 'save',
        draft: { title: 't', note: 'n', refs: [{ path: 'missing', line: 1 }] },
      }),
    ).toThrow(/indexed/);
  });
  it('follows static calls, finds tests and respects cancellation without a provider', async () => {
    const browser = await MemoryIndex.build({
      name: 'memory',
      skipped: 0,
      files: new Map(Object.entries(project).map(([name, body]) => [name, new Blob([body])])),
    });
    await browser.loadMeanings();
    const api = { query: vi.fn(async (q) => browser.execute(q)) } as unknown as Platform;
    const signal = new AbortController();
    const result = await research(
      api,
      'total price',
      { path: 'cart.ts', line: 2 },
      [],
      signal.signal,
      () => {},
    );
    expect(result.trail.some((row) => row.text.includes('total calls price'))).toBe(true);
    expect(result.evidence.some((row) => row.test)).toBe(true);
    expect(result.evidence.length).toBeLessThanOrEqual(8);
    const stale = {
      query: async (q: Parameters<Platform['query']>[0]) => {
        if (q.type === 'source' && q.path === 'payment.ts')
          throw new Error('File changed. Refresh the workspace.');
        return browser.execute(q);
      },
    } as unknown as Platform;
    const partial = await research(stale, 'price', undefined, [], signal.signal, () => {});
    expect(partial.warnings.join(' ')).toContain('Skipped unavailable evidence in payment.ts');
    await expect(
      research(stale, 'price', { path: 'payment.ts', line: 1 }, [], signal.signal, () => {}),
    ).rejects.toThrow('File changed');
    signal.abort();
    await expect(research(api, 'anything', undefined, [], signal.signal, () => {})).rejects.toThrow();
  });
});

describe('read-only autonomous model follow-up', () => {
  const req: InquiryRequest = {
    workspace: 'shop',
    question: 'Why is the total wrong?',
    connection: { endpoint: 'http://localhost:3001/v1/chat/completions', key: 'secret', model: 'test' },
    excerpts: Object.entries(project).map(([path, text]) => ({ path, text, start: 1 })),
  };
  const session = {
    project: { id: 'shop' },
    query: async ({ path }: { path: keyof typeof project }) => project[path].split('\n'),
  } as unknown as Session;
  function model(...replies: unknown[]) {
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) =>
      Response.json({ choices: [{ message: { content: JSON.stringify(replies.shift()) } }] }),
    );
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }
  it('requests by index, validates citations and keeps unrequested body text out of HTTP', async () => {
    const valid = { path: 'cart.ts', line: 2, title: 'Total', detail: 'Pass quantity' };
    const fetch = model(
      { read: [2] },
      {
        answer: 'Follow price',
        findings: [valid, { ...valid, line: 6 }, { ...valid, path: 'authors.py' }],
        edit: { before: 'x', after: 'y', reason: 'test' },
      },
    );
    const result = await inquire(session, req, new AbortController().signal);
    expect(result.findings).toEqual([valid]);
    expect(result.rounds).toEqual([[0], [2]]);
    expect(result).not.toHaveProperty('edit');
    const bodies = fetch.mock.calls.map(([, init]) => String(init.body));
    expect(bodies[0]).not.toContain('return price');
    expect(bodies[1]).toContain('return price');
    expect(bodies.join('')).not.toMatch(/author_name|secret/);
  });
  it.each([[0], [9], [-1], [1, 1], [1, 2, 3], ['../x']].map((read) => ({ read })))(
    'rejects unapproved or repeated indices $read',
    async ({ read }) => {
      const fetch = model({ read });
      await expect(inquire(session, req, new AbortController().signal)).rejects.toThrow(/unapproved/);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it('bounds provider requests and rejects stale reviewed content', async () => {
    const fetch = model({ read: [1] }, { read: [2] }, { read: [3] });
    const result = await inquire(session, req, new AbortController().signal);
    expect(result.limited).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    await expect(
      inquire(
        session,
        { ...req, excerpts: [{ path: 'cart.ts', start: 1, text: 'forged' }] },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/Evidence changed/);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

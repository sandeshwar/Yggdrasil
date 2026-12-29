import { execFileSync } from 'node:child_process';
import {
  readdirSync,
  readFileSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import { validate } from '../main/validation.js';
import { investigate } from '../shared/investigate.js';
import type { IndexStatus, Project } from '../shared/platform.js';
import { Session } from '../main/session.js';
import { OpenRequest } from '../main/openRequest.js';
import { Repositories } from '../main/assistant/repositories.js';
import { AssistantController } from '../main/assistant/controller.js';
import { linkedCache } from '../main/assistant/linkedCache.js';
import * as verification from '../main/assistant/verify.js';
import { compareVersions } from '../main/assistant/verifyEngine.js';

const updates = new Map<string, (update: IndexStatus) => void>();

// Skip the worker transport so source-tree tests use real SQLite, extraction,
// query validation and stamp-checked source without requiring a desktop build.
vi.mock('../main/session.js', () => ({
  Session: class {
    db: WorkspaceIndex;
    indexRevision = 0;
    enabled = true;
    constructor(
      readonly project: Project,
      readonly root: string,
      dbPath: string,
      _progress: unknown,
      onUpdate?: (state: IndexStatus) => void,
    ) {
      if (onUpdate) updates.set(project.id, onUpdate);
      this.db = new WorkspaceIndex(root, dbPath);
    }
    status(enabled = this.enabled) {
      this.enabled = enabled;
      return { id: this.project.id, enabled, watching: 0, limited: false };
    }
    async load() {
      const summary = this.db.refresh();
      this.indexRevision++;
      return { ...this.project, summary, entry: null };
    }
    async query(q: unknown) {
      validate(q);
      switch (q.type) {
        case 'reach':
          return this.db.reach(q);
        case 'list':
          return this.db.list(q.dir, q.offset, 100);
        case 'investigate':
          return investigate(this.db, q.query);
        case 'search':
          return this.db.search(q.mode, q.query, 80);
        case 'source':
          return this.db.source(q.path, q.start, q.count);
        case 'detail':
          return this.db.detail(q.path);
        default:
          throw new Error('Unsupported test query');
      }
    }
    close = vi.fn(() => this.db.close());
  },
}));

let home: string;
let active: Session;
let repos: Repositories;
let library: string;

function folder(dir: string, files: Record<string, string> = {}) {
  const root = join(home, dir);
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

function open(root: string, id = 'local') {
  return new Session({ id, name: basename(root), location: root }, root, ':memory:', () => {});
}

beforeEach(async () => {
  // The worker and checkedPath both use native canonical paths, including
  // expansion of short Windows temp directory names.
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'linked-case-')));
  active = open(
    folder('ui/shop', {
      'package.json': '{"name":"shopping-cart"}',
      'src/index.ts': [
        "import { settle } from '@org/ledger';",
        "import type { Item } from '@org/ledger/types';",
        "import { legacy } from '@org/ledger-old';",
        '// @org/ledger',
        'export const checkout = (item:Item) => settle(item);',
      ].join('\n'),
    }),
  );
  library = folder('api/shop', {
    'package.json': JSON.stringify({ name: '@org/ledger', exports: { '.': { import: './src/bill.ts' } } }),
    'src/bill.ts': '// internal\r\nexport function settle(item) {\r\n  return chargeBalance(item);\r\n}',
    '.gitignore': 'ignored.ts\n',
    'ignored.ts': 'export const chargeBalance=0;',
  });
  repos = new Repositories(() => active, [folder('profile')]);
  expect(realpathSync.native(active.root)).toBe(active.root);
  await repos.bind(await active.load());
});
afterEach(() => {
  vi.restoreAllMocks();
  updates.clear();
  repos.reset();
  active.close();
  rmSync(home, { recursive: true, force: true });
});

describe('linked repository investigations', () => {
  it.each(['x', 'ws'])('finds root and subpath importers for short package %s', async (name) => {
    folder('ui/shop', {
      'roots.ts': `import '${name}';\nimport "${name}";`,
      'double.ts': `import "${name}/sub";`,
      'single.ts': `import '${name}/other';`,
    });
    await repos.bind(await active.load());
    await repos.link(
      folder('short', {
        'package.json': JSON.stringify({ name, main: 'index.js' }),
        'index.js': 'export const ok = true;',
        'sub.js': 'export function handleHandshake(){}',
      }),
    );
    const result = await repos.search('handleHandshake');
    expect(result.links).toHaveLength(4);
    expect(result.links.map(({ specifier, target }) => [specifier, target])).toEqual(
      expect.arrayContaining([
        [name, 'index.js'],
        [name + '/sub', undefined],
        [name + '/other', undefined],
      ]),
    );
  });
  it('returns qualified imports and exact previews even with identical folder names', async () => {
    const list = await repos.link(library);
    expect(list).toMatchObject([
      { alias: 'r0', name: 'shop', packageName: 'shopping-cart', entry: 'src/index.ts' },
      { alias: 'r1', name: 'shop', packageName: '@org/ledger', entry: 'src/bill.ts' },
    ]);
    const result = await repos.search('chargeBalance');
    expect(result.results[0].data.matches).toEqual([]);
    expect(result.results[1].data.matches[0]).toMatchObject({ path: 'src/bill.ts', line: 3 });
    expect(result.links).toEqual([
      {
        from: 'r0',
        path: 'src/index.ts',
        line: 1,
        specifier: '@org/ledger',
        to: 'r1',
        target: 'src/bill.ts',
      },
      { from: 'r0', path: 'src/index.ts', line: 2, specifier: '@org/ledger/types', to: 'r1' },
    ]);
    expect(JSON.stringify(result)).not.toContain(home);
    expect(JSON.stringify(result)).not.toContain('return chargeBalance(item)');
    expect(await repos.source('r1', 'src/bill.ts', 2, 2)).toEqual([
      'export function settle(item) {',
      '  return chargeBalance(item);',
    ]);
    expect((await repos.detail('r1', 'src/bill.ts')).symbols[0].name).toBe('settle');
    await expect(repos.source('r1', 'ignored.ts', 1, 1)).rejects.toThrow(/index/);
    await expect(repos.source('r1', '../shop/src/index.ts', 1, 1)).rejects.toThrow(/Invalid/);
    await expect(repos.source('r1', 'src/bill.ts', 1, 501)).rejects.toThrow(/Invalid/);
  });

  it('requires unambiguous indexed package metadata and ignores manifest path escapes', async () => {
    await repos.link(library);
    await repos.link(
      folder('duplicate', { 'package.json': '{"name":"@org/ledger","main":"../api/shop/src/bill.ts"}' }),
    );
    expect(repos.list()[2].entry).toBeUndefined();
    expect((await repos.search('checkout')).links).toEqual([]);
    repos.unlink('r2');
    await repos.link(folder('shop', { 'package.json': 'not json' }));
    expect(repos.list()[2].packageName).toBeUndefined();
    expect((await repos.search('checkout')).links).toHaveLength(2);
  });

  it('finds short package names, limits consumer lookup and omits unrelated imports', async () => {
    await repos.link(library);
    await repos.link(
      folder('network', {
        'package.json': '{"name":"ws"}',
        'index.js': 'export function negotiateConnection() {}',
      }),
    );
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        'client' + i + '.js',
        'import WebSocket from "ws";\nimport {settle} from "@org/ledger";',
      ]),
    );
    await repos.link(folder('clients', files));
    const result = await repos.search('negotiateConnection');
    expect(result.partial).toBe(true);
    expect(result.links).toHaveLength(10);
    for (const link of result.links)
      expect(link).toMatchObject({ from: 'r3', to: 'r2', specifier: 'ws', line: 1, target: 'index.js' });
  });

  it('canonicalizes the active root before comparing an alternate directory spelling', async () => {
    const alias = join(home, 'active-alias');
    symlinkSync(active.root, alias, 'junction');
    const original = active.root;
    Object.defineProperty(active, 'root', { value: alias });
    await expect(repos.link(original)).rejects.toThrow(/overlap/);
    await expect(repos.link(join(home, 'ui'))).rejects.toThrow(/overlap/);
  });

  it('rejects nested, overlapping, protected, duplicate and excess roots', async () => {
    await repos.link(library);
    const duplicate = join(home, 'duplicate');
    symlinkSync(library, duplicate, 'junction');
    for (const root of [
      library,
      duplicate,
      join(home, 'api'),
      join(library, 'src'),
      active.root,
      join(home, 'ui'),
      join(home, 'profile'),
    ])
      await expect(repos.link(root)).rejects.toThrow(/overlap/);
    await repos.link(folder('a'));
    await repos.link(folder('b'));
    await expect(repos.link(folder('c'))).rejects.toThrow(/three/);
    expect(() => repos.unlink('r0')).toThrow(/active/);
    expect(() => repos.resolve('__proto__')).toThrow(/no longer linked/);
    const old = repos.resolve('r1');
    repos.unlink('r1');
    expect(old.close).toHaveBeenCalledOnce();
    expect((await repos.link(library))[3].alias).toBe('r4');
    await expect(repos.source('r1', 'src/bill.ts', 1, 1)).rejects.toThrow(/no longer linked/);
  });

  it('discards stale results and never publishes a cancelled index', async () => {
    const pending = repos.link(library);
    await expect(repos.link(library)).rejects.toThrow(/already/);
    repos.cancel();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(repos.list()).toHaveLength(1);
    await repos.link(library);
    const linked = repos.resolve('r1');
    const search = repos.search('settle');
    const preview = repos.source('r0', 'src/index.ts', 1, 1);
    repos.reset();
    await expect(search).rejects.toThrow(/cancelled/);
    await expect(preview).rejects.toThrow(/cancelled/);
    expect(linked.close).toHaveBeenCalledOnce();
    expect(active.close).not.toHaveBeenCalled();
  });

  it('keeps linked failures alongside newer primary metadata during open', async () => {
    const removed = folder('gone');
    await repos.link(removed);
    rmSync(removed, { recursive: true });
    const request = new OpenRequest();
    const workspace = await active.load();
    const loading = request.bind(repos, workspace, true);
    request.latest = {
      ...workspace,
      summary: { ...workspace.summary, files: 12, warnings: ['new warning'] },
    };
    await loading;
    const result = request.result(workspace);
    expect(result.summary.files).toBe(12);
    expect(result.summary.warnings).toEqual(['new warning', expect.stringMatching(/Could not refresh.*r1/)]);
  });

  it('cancels the pending linked worker, stops the remaining scans and reports the active primary', async () => {
    await repos.link(library);
    await repos.link(folder('another'));
    const previous = repos.resolve('r1');
    const workspace = await active.load();
    const request = new OpenRequest();
    const starts: Session[] = [];
    const spy = vi.spyOn(Session.prototype, 'load').mockImplementation(async function (this: Session) {
      starts.push(this);
      request.cancel();
      throw new Error('Worker terminated');
    });
    try {
      await request.bind(repos, workspace, true);
      expect(starts.map((s) => s.project.id)).toEqual(['r1']);
      expect(starts[0].close).toHaveBeenCalledOnce();
      expect(previous.close).not.toHaveBeenCalled();
      expect(repos.resolve('r1')).toBe(previous);
      expect(repos.resolve('r0')).toBe(active);
      expect(request.result(workspace).summary.warnings).toContainEqual(
        expect.stringMatching(/Linked refresh cancelled/),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps aliases on refresh, reports failures, and drops all links on a workspace switch', async () => {
    const removed = folder('remove');
    await repos.link(removed);
    await repos.link(library);
    const old = repos.resolve('r2');
    writeFileSync(join(library, 'src/bill.ts'), 'export const fixed = true;');
    await expect(repos.source('r2', 'src/bill.ts', 1, 1)).rejects.toThrow(/changed/);
    active.close();
    active = open(active.root);
    await repos.bind(await active.load());
    rmSync(removed, { recursive: true });
    await expect(repos.refreshAll()).rejects.toThrow(/r1/);
    expect(old.close).toHaveBeenCalledOnce();
    expect(await repos.source('r2', 'src/bill.ts', 1, 1)).toEqual(['export const fixed = true;']);
    const replacement = repos.resolve('r2');
    active.close();
    active = open(folder('other'), 'other');
    expect(() => repos.resolve('r2')).toThrow(/changed/);
    await repos.bind(await active.load());
    expect(replacement.close).toHaveBeenCalledOnce();
    expect(repos.list()).toHaveLength(1);
    expect((await repos.link(library))[1].alias).toBe('r3');
  });
});

describe('multi-repository workspace', () => {
  function profile() {
    return join(home, 'profile');
  }
  const approved = async () => true;
  const saved = (
    kind: 'save' | 'saved' | 'restore' | 'restoreCached' | 'forget' | 'clearCache',
    confirm: (title: string, detail: string) => Promise<boolean> = approved,
  ) => repos.fleet({ kind, workspace: 'local' }, profile(), confirm);
  it('searches every live checkout and scopes tree navigation to valid alias and directory', async () => {
    await repos.link(library);
    const lookup = { kind: 'find', mode: 'files', query: 'src/', workspace: 'local' } as const;
    const results = await repos.fleet(lookup, profile(), approved);
    expect(results).toMatchObject({
      kind: 'matches',
      hits: [
        { repo: 'r0', path: 'src/index.ts' },
        { repo: 'r1', path: 'src/bill.ts' },
      ],
    });
    expect(JSON.stringify(results)).not.toContain(home);
    const browse = { kind: 'browse', alias: 'r1', dir: 'src', offset: 0, workspace: 'local' } as const;
    expect(await repos.fleet(browse, profile(), approved)).toMatchObject({
      kind: 'entries',
      entries: [{ path: 'src/bill.ts' }],
    });
    await expect(repos.fleet({ ...browse, dir: '../src' }, profile(), approved)).rejects.toThrow(/Invalid/);
    await expect(repos.fleet({ ...browse, alias: 'r2' }, profile(), approved)).rejects.toThrow(/no longer/);
    await expect(repos.fleet({ ...lookup, workspace: 'other' }, profile(), approved)).rejects.toThrow(
      /Invalid/,
    );
    await expect(repos.fleet({ ...lookup, mode: 'text', query: 'a' }, profile(), approved)).rejects.toThrow(
      /Invalid/,
    );
    const pending = repos.fleet(lookup, profile(), approved);
    repos.unlink('r1');
    await expect(pending).rejects.toThrow(/cancelled/);
  });

  it('updates active metadata without ending the linked sessions', async () => {
    await repos.link(library);
    const linked = repos.resolve('r1');
    writeFileSync(join(active.root, 'fresh.ts'), 'export function added(){}');
    await repos.updatePrimary(await active.load());
    expect(repos.list()[0].files).toBe(3);
    expect(repos.resolve('r1')).toBe(linked);
  });

  it('waits for the unlinked SQLite worker to exit before clearing cached files', async () => {
    await repos.link(library);
    const worker = repos.resolve('r1');
    const close = worker.close;
    let release!: (code: number) => void;
    const exiting = new Promise<number>((resolve) => {
      release = resolve;
    });
    worker.close = () => {
      close();
      return exiting;
    };
    repos.unlink('r1');
    const confirm = vi.fn(approved);
    const clear = saved('clearCache', confirm);
    await Promise.resolve();
    expect(confirm).not.toHaveBeenCalled();
    release(0);
    await expect(clear).resolves.toMatchObject({ cachedBytes: 0 });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('saves only after native confirmation, restores to fresh aliases, forgets without unlinking', async () => {
    await repos.link(library);
    const decline = vi.fn(async () => false);
    expect(await saved('save', decline)).toMatchObject({ cancelled: true });
    expect(readdirSync(profile())).toEqual([]);
    const confirmation = vi.fn(approved);
    expect(await saved('save', confirmation)).toMatchObject({ saved: 1 });
    expect(confirmation).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('shop'));
    const file = join(profile(), readdirSync(profile())[0]);
    if (process.getuid) expect(statSync(file).mode & 0o077).toBe(0);
    expect(readFileSync(file, 'utf8')).not.toContain('settle');
    await expect(saved('restore')).rejects.toThrow(/Unlink/);
    repos.unlink('r1');
    expect(await saved('saved')).toMatchObject({ saved: 1, repos: [{ alias: 'r0' }] });
    expect(await saved('restore', decline)).toMatchObject({ cancelled: true });
    expect(repos.list()).toHaveLength(1);
    expect(await saved('restore')).toMatchObject({ saved: 1, repos: [{ alias: 'r0' }, { alias: 'r2' }] });
    expect(await saved('forget')).toMatchObject({ saved: 0 });
    expect(readdirSync(profile())).toEqual([]);
    expect(repos.list()).toHaveLength(2);
  });

  it('returns the published links with a warning when optional accounting fails', async () => {
    await repos.link(library);
    await saved('save');
    repos.unlink('r1');
    expect(await saved('saved')).toMatchObject({ saved: 1, cachedBytes: 0 });
    const cache = linkedCache(profile(), active.root);
    const unexpected = join(dirname(await cache.file(library)), '.DS_Store');
    writeFileSync(unexpected, 'unrelated');
    const result = await saved('restore');
    expect(repos.list()[1]).toMatchObject({ alias: 'r2', packageName: '@org/ledger' });
    expect(result).toMatchObject({
      kind: 'links',
      saved: 1,
      repos: repos.list(),
      warning: expect.stringMatching(/cache/),
    });
    expect(result).not.toHaveProperty('cachedBytes');
    expect(JSON.stringify(result)).not.toContain(home);
    expect(await saved('saved')).toMatchObject({ saved: 1, warning: expect.any(String) });
    expect(await saved('save')).toMatchObject({ saved: 1, warning: expect.any(String) });
    repos.unlink('r2');
    // Opening or deleting cache files must still enforce strict validation.
    await expect(saved('restoreCached')).rejects.toThrow(/unexpected/);
    await expect(saved('clearCache')).rejects.toThrow(/unexpected/);
    expect(repos.list()).toHaveLength(1);
    expect(readFileSync(unexpected, 'utf8')).toBe('unrelated');
    expect(await saved('forget')).toMatchObject({ saved: 0, warning: expect.any(String) });
    expect(await saved('saved')).toMatchObject({ saved: 0 });
  });

  it('never publishes an incomplete list when the last folder has moved', async () => {
    const unavailable = folder('unavailable');
    await repos.link(library);
    await repos.link(unavailable);
    await saved('save');
    repos.unlink('r1');
    repos.unlink('r2');
    rmSync(unavailable, { recursive: true });
    await expect(saved('restore')).rejects.toThrow(/unavailable/);
    expect(repos.list()).toHaveLength(1);
    expect(await saved('saved')).toMatchObject({ saved: 2 });
  });

  it('rejects invalid lists, workspace transitions and redirected roots', async () => {
    await repos.link(library);
    await expect(
      saved('save', async () => {
        repos.cancel();
        return true;
      }),
    ).rejects.toThrow(/cancelled/);
    await saved('save');
    repos.unlink('r1');
    const file = join(profile(), readdirSync(profile())[0]);
    const body = JSON.parse(readFileSync(file, 'utf8'));
    const redirected = join(home, 'redirected');
    symlinkSync(library, redirected, 'junction');
    writeFileSync(file, JSON.stringify({ ...body, roots: [redirected] }));
    await expect(saved('restore')).rejects.toThrow(/moved/);
    const ask = vi.fn(approved);
    for (const roots of [[library, library], ['../src'], ['bad\nlink'], [home, home, home, home]]) {
      writeFileSync(file, JSON.stringify({ ...body, roots }));
      await expect(saved('restore', ask)).rejects.toThrow(/could not be read/);
    }
    expect(ask).not.toHaveBeenCalled();
    expect(repos.list()).toHaveLength(1);
    await saved('forget');
    expect(readdirSync(profile())).toEqual([]);
  });
});

describe('linked package impact', () => {
  it.each(['path', 'events', 'order-utils'])(
    'agrees on built-in and ordinary imports in search and impact (%s)',
    async (name) => {
      const builtin = name !== 'order-utils';
      folder('ui/shop', { 'consumer.js': "import '" + name + "';\nimport 'node:" + name + "';" });
      await repos.bind(await active.load());
      await repos.link(
        folder('utils', {
          'package.json': JSON.stringify({ name, main: 'lib.js' }),
          'lib.js': 'export function calculateTotal(){}',
        }),
      );
      const search = await repos.search('calculateTotal');
      expect(search.links.map((link) => link.specifier)).toEqual(builtin ? [] : [name]);
      const impact = await repos.fleet(
        { workspace: 'local', kind: 'impact', alias: 'r1', path: 'lib.js' },
        folder('profile'),
        async () => false,
      );
      expect(impact).toMatchObject({
        kind: 'impact',
        groups: builtin ? [] : [{ repo: 'r0', sites: [{ path: 'consumer.js', line: 1, via: name }] }],
      });
    },
  );

  it('connects a package entry to direct and downstream consumers with an exact site', async () => {
    await repos.link(library);
    await repos.link(
      folder('mobile', {
        'package.json': '{"name":"mobile","main":"index.js"}',
        'index.js': "import { checkout } from 'shopping-cart';",
        'cart.test.js': "import './index.js';",
      }),
    );
    const result = await repos.fleet(
      { workspace: 'local', kind: 'impact', alias: 'r1', path: 'src/bill.ts' },
      folder('profile'),
      async () => false,
    );
    expect(result).toMatchObject({
      kind: 'impact',
      partial: false,
      groups: [
        { repo: 'r0', sites: [{ path: 'src/index.ts', line: 1, via: '@org/ledger', provider: 'r1' }] },
        {
          repo: 'r2',
          sites: [
            { path: 'index.js', via: 'shopping-cart', provider: 'r0' },
            { path: 'cart.test.js', via: 'index.js', test: true },
          ],
        },
      ],
    });
  });
  it('does not invent edges for ambiguous packages, invalid aliases or unmatched subpaths', async () => {
    await repos.link(library);
    await repos.link(folder('other', { 'package.json': '{"name":"@org/ledger"}' }));
    const req = { workspace: 'local', kind: 'impact' as const, alias: 'r1', path: 'src/bill.ts' };
    const result = await repos.fleet(req, folder('profile'), async () => false);
    expect(result).toMatchObject({
      kind: 'impact',
      groups: [],
      notes: [expect.stringContaining('Multiple')],
    });
    for (const extra of [{ alias: 'r18' }, { path: '../file' }, { path: 'absent.ts' }])
      await expect(repos.fleet({ ...req, ...extra }, folder('profile'), async () => false)).rejects.toThrow();
    for (const seed of [{ name: '../path' }, { name: '*' }, { name: 'a/b' }, { path: '/tmp' }])
      expect(() => validate({ type: 'reach', seed })).toThrow();
  });
});

describe('package metadata during repair', () => {
  const original = 'export function price(q){return q*2}';
  const replacement = 'export function price(q){return q*6}';
  const caller = "import {price} from 'my-lib'; export const total = price(4)";
  const probe = "import {total} from 'r0/cart'; assert(total === 16)";
  const notify = vi.fn<(state: IndexStatus) => void>();
  const confirm = vi.fn(async () => true);
  let assistant: AssistantController;

  beforeEach(async () => {
    folder('ui/shop', { 'cart.js': caller });
    folder('api/shop', {
      'package.json': '{"name":"my-lib","main":"price.js"}',
      'price.js': original,
      'new.js': replacement,
    });
    repos.reset();
    notify.mockClear();
    confirm.mockClear();
    repos = new Repositories(() => active, [folder('profile')], notify);
    await repos.bind(await active.load());
    await repos.link(library);
    assistant = new AssistantController(() => active, confirm, repos);
    // Exercise real isolated verification without the packaged worker entry.
    vi.spyOn(verification, 'verify').mockImplementation((files, probe, _signal, packages = {}) =>
      compareVersions({ files, probe, packages }),
    );
  });

  function proposal(repo: string, path = 'price.js') {
    return {
      workspace: 'local',
      report: 'Wrong price',
      files: [
        { path: 'cart.js', repo: 'r0', text: caller, start: 1, editable: false },
        { path, repo, text: path === 'new.js' ? replacement : original, start: 1, editable: true },
      ],
      replacements: [{ index: 1, text: original.replace('2', '4') }],
    };
  }

  async function verified(alias: string, path?: string) {
    const { plan } = await assistant.diagnose(proposal(alias, path));
    const id = plan!.id;
    expect(await assistant.verify(id, probe)).toMatchObject({
      before: { status: 'failed' },
      after: { status: 'passed' },
    });
    return id;
  }

  async function manifest(exports: unknown, source = 'price.js') {
    writeFileSync(
      join(library, 'package.json'),
      JSON.stringify({ name: 'my-lib', source, main: 'price.js', exports }),
    );
    await repos.refresh('r1');
    expect(repos.list()[1].entry).toBe(source);
  }

  it('withholds approval if the indexed relative dependency is missing from the selection', async () => {
    const text = "import {price} from './fee'; export const total = price(4)";
    folder('ui/shop', { 'cart.ts': text, 'fee.tsx': original, 'fee/index.ts': original });
    await repos.updatePrimary(await active.load());
    expect((await repos.detail('r0', 'cart.ts')).imports[0].target).toBe('fee.tsx');
    const request = proposal('r0', 'fee/index.ts');
    request.files[0] = { ...request.files[0], path: 'cart.ts', text };
    vi.spyOn(verification, 'baseline').mockImplementation(
      async (files, probe, _signal, packages, baselineTargets) =>
        (await compareVersions({ files, probe, packages, baselineTargets })).before,
    );
    const { baseline } = await assistant.diagnose({
      ...request,
      replacements: undefined,
      baselineProbe: probe,
    });
    expect(baseline).toMatchObject({ status: 'error', message: expect.stringMatching(/workspace index/) });
    const { plan } = await assistant.diagnose(request);
    expect(await assistant.verify(plan!.id, probe)).toMatchObject({
      before: { status: 'error' },
      after: { status: 'error' },
    });
    await expect(assistant.write(plan!.id, false)).rejects.toThrow(/regression/);
    expect(confirm).not.toHaveBeenCalled();
    expect(readFileSync(join(active.root, 'fee/index.ts'), 'utf8')).toBe(original);

    request.files[1].path = 'fee.tsx';
    request.files.push({ ...request.files[1], path: 'fee/index.ts', editable: false });
    const correct = await assistant.diagnose(request);
    const id = correct.plan!.id;
    expect(await assistant.verify(id, probe)).toMatchObject({
      before: { status: 'failed' },
      after: { status: 'passed' },
    });
    confirm.mockResolvedValueOnce(false);
    expect(await assistant.write(id, false)).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    expect(readFileSync(join(active.root, 'fee.tsx'), 'utf8')).toBe(original);
  });

  async function legacy(main: string, files: Record<string, string> = {}) {
    folder('api/shop', {
      'package.json': JSON.stringify({ name: 'my-lib', type: 'module', main }),
      'index.js': original,
      ...files,
    });
    await repos.refresh('r1');
    return repos.list()[1];
  }

  function expectNodeEntry(path: string) {
    symlinkSync(library, join(folder('ui/shop/node_modules'), 'my-lib'), 'junction');
    const output = execFileSync(
      process.execPath,
      ['--no-warnings', '--input-type=module', '-e', "console.log(import.meta.resolve('my-lib'))"],
      { cwd: active.root, encoding: 'utf8' },
    );
    expect(output.trim()).toBe(pathToFileURL(join(library, path)).href);
  }

  it.each(['dist/price.js', 'ignored.ts', 'bundle.min.js', 'binary.js'])(
    'does not offer Apply for an index fallback over an unavailable main %s',
    async (path) => {
      const info = await legacy('./' + path, { [path]: path === 'binary.js' ? '\0' : original });
      expectNodeEntry(path);
      expect(info.entry).toBe('index.js');
      expect(info.verificationEntry).toBeUndefined();
      const { plan } = await assistant.diagnose(proposal('r1', 'index.js'));
      const result = await assistant.verify(plan!.id, probe);
      for (const outcome of [result.before, result.after]) {
        expect(outcome.status).toBe('error');
        expect(outcome.message).toMatch(/import was unavailable/);
      }
      await expect(assistant.write(plan!.id, false)).rejects.toThrow(/regression/);
      expect(confirm).not.toHaveBeenCalled();
      expect(readFileSync(join(library, 'index.js'), 'utf8')).toBe(original);
    },
  );

  it('never follows a symlink to establish a missing main', async () => {
    symlinkSync(folder('outside'), join(library, 'linked'), 'junction');
    const info = await legacy('./linked/absent.js');
    expect(info.entry).toBe('index.js');
    expect(info.verificationEntry).toBeUndefined();
  });

  it('allows a confirmed missing main but rechecks it during approval', async () => {
    const info = await legacy('./absent.js');
    expectNodeEntry('index.js');
    expect(info.verificationEntry).toBe('index.js');
    expect(info).not.toHaveProperty('missingEntries');
    const id = await verified('r1', 'index.js');
    confirm.mockImplementationOnce(async () => {
      writeFileSync(join(library, 'absent.js'), original);
      return true;
    });
    await expect(assistant.write(id, false)).rejects.toThrow(/Package resolution/);
    expect(confirm).toHaveBeenCalledOnce();
    expect(readFileSync(join(library, 'index.js'), 'utf8')).toBe(original);
  });

  it.each(['sub', 'dist'])(
    'resolves extensionless main ./%s to the file before the directory index',
    async (main) => {
      const path = main + '.js';
      const info = await legacy('./' + main, { [path]: original, [main + '/index.js']: replacement });
      expectNodeEntry(path);
      expect(info.verificationEntry).toBe(path);
      const id = await verified('r1', path);
      confirm.mockResolvedValueOnce(false);
      expect(await assistant.write(id, false)).toBe(false);
      expect(readFileSync(join(library, path), 'utf8')).toBe(original);
    },
  );

  it.each([
    { './price': './price.js' },
    { '.': null },
    { '.': { require: './price.js' } },
    { '.': { import: null, default: './price.js' } },
    { '.': { 'node-addons': null, default: './price.js' } },
    { '.': { 'node-addons': './missing.js', default: './price.js' } },
    { '.': { 'module-sync': null, default: './price.js' } },
    { '.': { 1: './new.js', default: './price.js' } },
    { '.': './missing.js' },
    { '.': './price' },
  ])('keeps navigation hints but refuses unavailable root imports with exports %j', async (exports) => {
    await manifest(exports);
    expect(repos.list()[1].verificationEntry).toBeUndefined();
    const { plan } = await assistant.diagnose(proposal('r1'));
    const result = await assistant.verify(plan!.id, probe);
    for (const outcome of [result.before, result.after]) {
      expect(outcome.status).toBe('error');
      expect(outcome.message).toMatch(/import was unavailable/);
    }
    await expect(assistant.write(plan!.id, false)).rejects.toThrow(/regression/);
    expect(confirm).not.toHaveBeenCalled();
    unchanged();
  });

  it('refuses a fallback-only fix when Node imports the node-addons entry', async () => {
    folder('api/shop', {
      'package.json': JSON.stringify({
        name: 'my-lib',
        type: 'module',
        exports: { '.': { 'node-addons': './native.js', default: './price.js' } },
      }),
      'native.js': original,
    });
    await repos.refresh('r1');

    // Use the package self-reference so the actual ESM loader sees this manifest.
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', caller + "; console.log(import.meta.resolve('my-lib'), total)"],
      { cwd: library, encoding: 'utf8' },
    );
    expect(output.trim()).toBe(pathToFileURL(join(library, 'native.js')).href + ' 8');
    const { plan } = await assistant.diagnose(proposal('r1'));
    const result = await assistant.verify(plan!.id, probe);
    expect(result.after.status).toBe('error');
    expect(result.after.message).toMatch(/import was unavailable/);
    await expect(assistant.write(plan!.id, false)).rejects.toThrow(/regression/);
    expect(confirm).not.toHaveBeenCalled();
    expect(repos.list()[1]).toMatchObject({ entry: 'native.js', verificationEntry: 'native.js' });
    unchanged();
  });

  it('uses a permitted import target even when navigation prefers another source', async () => {
    await manifest({ '.': { require: './new.js', import: './price.js' } }, 'new.js');
    expect(repos.list()[1].verificationEntry).toBe('price.js');
    const id = await verified('r1');
    confirm.mockResolvedValueOnce(false);
    expect(await assistant.write(id, false)).toBe(false);
    unchanged();
    expect(await assistant.write(id, false)).toBe(true);
    expect(readFileSync(join(library, 'price.js'), 'utf8')).toBe(original.replace('2', '4'));
  });

  it.each([undefined, './sub'])('refuses a false pass against source when main is %s', async (main) => {
    folder('api/shop', {
      'package.json': JSON.stringify({ name: 'my-lib', source: 'price.js', main }),
      'index.js': replacement,
      'sub/index.js': replacement,
    });
    await repos.refresh('r1');
    const { plan } = await assistant.diagnose(proposal('r1'));
    const result = await assistant.verify(plan!.id, probe);
    expect(result.after.status).toBe('error');
    expect(repos.list()[1]).toMatchObject({
      entry: 'price.js',
      verificationEntry: main ? 'sub/index.js' : 'index.js',
    });
    await expect(assistant.write(plan!.id, false)).rejects.toThrow(/regression/);
    expect(confirm).not.toHaveBeenCalled();
    unchanged();
  });

  it('uses the declared legacy main when the navigation source is a different implementation', async () => {
    await manifest(undefined, 'new.js');
    const id = await verified('r1');
    expect(repos.list()[1].verificationEntry).toBe('price.js');
    expect(await assistant.write(id, false)).toBe(true);
    expect(readFileSync(join(library, 'new.js'), 'utf8')).toBe(replacement);
  });

  it('refuses an unindexed manifest redirect during native approval', async () => {
    const id = await verified('r1');
    confirm.mockImplementationOnce(async () => {
      redirect();
      return true;
    });
    await expect(assistant.write(id, false)).rejects.toThrow(/Package resolution/);
    unchanged();
    await expect(assistant.diagnose(proposal('r1'))).rejects.toThrow(/Package resolution/);
    await repos.refresh('r1');
    await verified('r1', 'new.js');
  });

  function redirect() {
    writeFileSync(join(library, 'package.json'), '{"name":"my-lib","main":"new.js"}');
  }

  function unchanged() {
    expect(readFileSync(join(library, 'price.js'), 'utf8')).toBe(original);
    expect(readFileSync(join(library, 'new.js'), 'utf8')).toBe(replacement);
  }

  it.each(['verification', 'approval'])(
    'refuses stale metadata during %s until the description is published',
    async (phase) => {
      const linked = repos.resolve('r1');
      const id =
        phase === 'approval' ? await verified('r1') : (await assistant.diagnose(proposal('r1'))).plan!.id;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      async function reindex() {
        redirect();
        const workspace = await linked.load();
        const query = linked.query.bind(linked);
        vi.spyOn(linked, 'query').mockImplementationOnce(async (q) => {
          await barrier;
          return query(q);
        });
        updates.get('r1')!({ ...linked.status(), workspace });
        expect(repos.list()[1].entry).toBe('price.js');
        expect(await repos.source('r1', 'package.json', 1, 1)).toEqual(['{"name":"my-lib","main":"new.js"}']);
        return true;
      }
      try {
        if (phase === 'approval') {
          confirm.mockImplementationOnce(reindex);
          await expect(assistant.write(id, false)).rejects.toThrow(/Package resolution/);
          expect(confirm).toHaveBeenCalledOnce();
        } else {
          await reindex();
          await expect(assistant.verify(id, probe)).rejects.toThrow(/Package resolution/);
          expect(verification.verify).not.toHaveBeenCalled();
        }
        await expect(assistant.diagnose(proposal('r1'))).rejects.toThrow(/Package resolution/);
        unchanged();
      } finally {
        release();
      }
      await vi.waitFor(() => expect(repos.list()[1].entry).toBe('new.js'));
      await verified('r1', 'new.js');
    },
  );

  async function cachedLink() {
    const fleet = (kind: 'save' | 'restoreCached') =>
      repos.fleet({ workspace: 'local', kind }, join(home, 'profile'), async () => true);
    await fleet('save');
    repos.unlink('r1');
    await fleet('restoreCached');
    return { retained: repos.resolve('r2'), update: updates.get('r2')! };
  }

  it('resumes verification after cancellation before commit and a confirmed no-op scan', async () => {
    const { retained, update } = await cachedLink();
    const db = (retained as unknown as { db: WorkspaceIndex }).db;
    const generation = db.summary().updated;
    const id = await verified('r2');
    vi.spyOn(Session.prototype, 'load').mockImplementationOnce(async () => {
      repos.cancel();
      throw new Error('Replacement cancelled');
    });
    await expect(repos.refresh('r2')).rejects.toThrow(/cancelled/);
    expect(repos.resolve('r2')).toBe(retained);
    expect(retained.status().enabled).toBe(true);
    // A mere health notification or the start of a scan cannot lift the guard.
    update(retained.status());
    await expect(assistant.write(id, false)).rejects.toThrow(/Package resolution/);
    update({ ...retained.status(), updating: true });
    await expect(assistant.write(id, false)).rejects.toThrow(/Package resolution/);
    expect(confirm).not.toHaveBeenCalled();
    expect(db.refresh(undefined, undefined, []).updated).toBe(generation);
    update({ ...retained.status(), updating: false });
    expect(await assistant.verify(id, probe)).toMatchObject({ after: { status: 'passed' } });
    expect(await assistant.write(id, false)).toBe(true);
    expect(readFileSync(join(library, 'price.js'), 'utf8')).toBe(original.replace('2', '4'));
    expect(readFileSync(join(library, 'new.js'), 'utf8')).toBe(replacement);
  });

  it('invalidates a retained cached worker when a cancelled replacement already committed', async () => {
    const { retained, update } = await cachedLink();
    const id = await verified('r2');
    redirect();
    const load = Session.prototype.load;
    vi.spyOn(Session.prototype, 'load').mockImplementationOnce(async function (this: Session) {
      const result = await load.call(this);
      repos.cancel();
      return result;
    });
    await expect(repos.refresh('r2')).rejects.toThrow(/cancelled/);
    expect(repos.resolve('r2')).toBe(retained);
    // The old worker sees the candidate's commit before it reconciles.
    expect(await repos.source('r2', 'package.json', 1, 1)).toEqual(['{"name":"my-lib","main":"new.js"}']);
    await expect(assistant.write(id, false)).rejects.toThrow(/Package resolution/);
    await expect(assistant.verify(id, probe)).rejects.toThrow(/Package resolution/);
    await expect(assistant.diagnose(proposal('r2'))).rejects.toThrow(/Package resolution/);
    expect(confirm).not.toHaveBeenCalled();
    unchanged();

    update({ ...retained.status(), updating: true });
    update({ ...retained.status(), updating: false, workspace: await retained.load() });
    await vi.waitFor(() => expect(repos.list()[1].entry).toBe('new.js'));
    const fresh = await verified('r2', 'new.js');
    expect(await assistant.write(fresh, false)).toBe(true);
    expect(readFileSync(join(library, 'price.js'), 'utf8')).toBe(original);
    expect(readFileSync(join(library, 'new.js'), 'utf8')).toBe(original.replace('2', '4'));
  });
});

it.each(['manifest', 'source'])('discards a pending trace across a linked %s update', async (kind) => {
  repos.reset();
  const notify = vi.fn();
  repos = new Repositories(() => active, [], notify);
  await repos.bind(await active.load());
  folder('api/shop', { 'src/new.ts': 'export function settle() { return 3; }' });
  await repos.link(library);
  const linked = repos.resolve('r1');
  const query = active.query.bind(active);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(active, 'query').mockImplementationOnce(async (q) => {
    const result = await query(q);
    await barrier;
    return result;
  });
  const pending = repos.search('checkout');
  const entry = kind === 'manifest' ? 'src/new.ts' : 'src/bill.ts';
  try {
    if (kind === 'manifest')
      writeFileSync(join(library, 'package.json'), JSON.stringify({ name: '@org/ledger', main: entry }));
    else writeFileSync(join(library, 'src/bill.ts'), 'export function settle() {return 99;}');
    const workspace = await linked.load();
    notify.mockClear();
    updates.get('r1')!({ ...linked.status(), workspace });
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
    expect(repos.list()[1].entry).toBe(entry);
  } finally {
    release();
  }
  await expect(pending).rejects.toThrow(/changed/);
  const fresh = await repos.search('checkout');
  expect(fresh.links.find((link) => link.specifier === '@org/ledger')?.target).toBe(entry);
});

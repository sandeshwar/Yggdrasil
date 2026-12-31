'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');
const { register } = require('../extension.cjs');
const { settings, citations } = require('../files.cjs');
const { referenceProvider } = require('../references.cjs');

class Position {
  constructor(line, character) {
    Object.assign(this, { line, character });
  }
}
class Range {
  constructor(start, end) {
    Object.assign(this, { start, end });
  }
}
function uri(fsPath) {
  return { scheme: 'file', fsPath, toString: () => pathToFileURL(fsPath).href };
}

function document(file) {
  const doc = {
    uri: file,
    version: 1,
    isDirty: false,
    isClosed: false,
    languageId: 'typescript',
    text: fs.readFileSync(file.fsPath, 'utf8').replace(/^\uFEFF/, ''),
  };
  const lines = () => doc.text.split(/\r\n?|\n/);
  doc.lineCount = lines().length;
  doc.lineAt = (line) => ({ text: lines()[line] });
  doc.getText = (range) =>
    range ? doc.lineAt(range.start.line).text.slice(range.start.character, range.end.character) : doc.text;
  doc.getWordRangeAtPosition = ({ line, character }) => {
    for (const match of doc.lineAt(line).text.matchAll(/\w+/g)) {
      const end = match.index + match[0].length;
      if (match.index <= character && character < end)
        return new Range(new Position(line, match.index), new Position(line, end));
    }
  };
  return doc;
}

const response = (data, mode = 'static') => ({
  schemaVersion: 1,
  snapshot: 'token',
  mode,
  partial: false,
  truncated: false,
  reasons: [],
  data,
});
const location = (doc, line = 1, column = 3) => ({
  uri: doc.uri,
  range: new Range(new Position(line, column), new Position(line, column + 4)),
});

async function fixture(t) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-ide-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'project');
  const installation = path.join(tmp, 'install');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(installation, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(installation, 'scripts', 'mcp.mjs'), '');
  const write = (file, body) => fs.writeFileSync(path.join(root, file), body);
  write('a.ts', 'export function call() {}\n');
  write('a.test.ts', 'import {call} from "./a";\ncall();\n');
  write('b.ts', '\uFEFF// use\r\n😀 call();\r\n');
  write('ignored.ts', '\n   call();');
  const user = { nodePath: fs.realpathSync.native(process.execPath), installationPath: installation };
  const handlers = new Map();
  const sink = {};
  const subscribe = (name) => (fn) => {
    sink[name] = fn;
    return { dispose() {} };
  };
  const f = {
    root,
    user,
    write,
    calls: [],
    opened: [],
    shown: [],
    warnings: [],
    choices: [],
    messages: [],
    picks: [],
    providers: 0,
    launches: 0,
    disposed: 0,
    input: 'Where is call used?',
  };
  const workspace = {
    isTrusted: true,
    workspaceFolders: [{ uri: uri(root) }],
    textDocuments: [],
    getConfiguration: () => ({
      inspect: (key) => ({ globalValue: user[key], workspaceValue: true, workspaceFolderValue: true }),
    }),
    onDidChangeWorkspaceFolders: subscribe('rootChanged'),
    onDidChangeConfiguration: subscribe('policyChanged'),
    async openTextDocument(file) {
      f.opened.push(file);
      const doc = f.open(path.relative(root, file.fsPath));
      return f.onOpen?.(doc) ?? doc;
    },
  };
  f.open = (file) => {
    const name = path.join(root, file);
    let doc = workspace.textDocuments.find((d) => d.uri.fsPath === name);
    if (!doc) {
      doc = document(uri(name));
      workspace.textDocuments.push(doc);
    }
    return doc;
  };
  f.origin = f.open('a.ts');
  const vscode = {
    Position,
    Range,
    Uri: { file: uri },
    workspace,
    env: {},
    QuickPickItemKind: { Separator: -1 },
    ProgressLocation: { Notification: 15 },
    window: {
      activeTextEditor: { document: f.origin, selection: { active: new Position(0, 17) } },
      showInputBox: async () => f.input,
      showQuickPick: async (items, options) => {
        if (typeof items[0] === 'string') {
          f.choices.push(items);
          return f.choice ?? items[0];
        }
        f.picks.push({ items, options });
        return f.pick?.(items);
      },
      showInformationMessage: (msg) => f.messages.push(msg),
      showWarningMessage: (msg) => f.warnings.push(msg),
      showTextDocument: (doc, options) => f.shown.push({ doc, options }),
      withProgress: (_, callback) => callback({}, { isCancellationRequested: false }),
    },
    commands: {
      registerCommand: (name, fn) => {
        handlers.set(name, fn);
        return { dispose: () => handlers.delete(name) };
      },
      executeCommand: async (name, file, position) => {
        f.providers++;
        assert.equal(name, 'vscode.executeReferenceProvider');
        assert.equal(file.fsPath, f.origin.uri.fsPath);
        assert.deepEqual(position, new Position(0, 16));
        return f.provide?.();
      },
    },
  };
  f.vscode = vscode;
  f.workspace = workspace;
  f.events = sink;
  f.run = (action) => handlers.get('yggdrasil.' + action)();
  f.context = [{ path: 'a.ts', line: 1, role: 'target', evidence: ['explicit'] }];
  f.tests = [{ path: 'a.test.ts', line: 2, depth: 1, evidence: ['literal', 'import_path'] }];
  const subscriptions = [];
  register(vscode, { subscriptions }, (policy) => {
    f.policy = policy;
    f.launches++;
    return {
      initialize: async () => {},
      dispose() {
        this.closed = true;
        f.disposed++;
      },
      async call(tool, args) {
        f.calls.push({ tool, args });
        const custom = f.respond?.(tool, args);
        if (custom) return custom;
        if (tool === 'ygg_status' || tool === 'ygg_refresh')
          return response({ ready: true, scannedAt: 1 }, 'status');
        if (tool === 'ygg_context') return response({ path: args.path, items: f.context });
        if (tool === 'ygg_tests')
          return {
            ...response({ path: args.path, items: f.tests, candidates: 20 }),
            partial: true,
            truncated: true,
            reasons: ['graph_limit'],
          };
        if (tool === 'ygg_search')
          return response({ items: args.query === 'ignored.ts' ? [] : [{ path: 'b.ts' }] });
        if (tool === 'ygg_changes')
          return response(
            { scope: args.scope, comparison: 'git1', items: [{ path: 'b.ts', indexed: true, status: 'M' }] },
            'git',
          );
        assert.fail('Unexpected tool');
      },
    };
  });
  f.dispose = () => subscriptions.splice(0).forEach((s) => s.dispose());
  t.after(f.dispose);
  await wait(5);
  return f;
}

test('only trusted local single folders and canonical paths in user settings authorize a host', async (t) => {
  const f = await fixture(t);
  const { workspace, user, root } = f;
  workspace.isTrusted = false;
  await f.run('inspect');
  workspace.isTrusted = true;
  workspace.workspaceFolders.push({ uri: uri(root) });
  await f.run('inspect');
  workspace.workspaceFolders.pop();
  f.vscode.env.remoteName = 'ssh-remote';
  await f.run('inspect');
  delete f.vscode.env.remoteName;
  const saved = user.nodePath;
  for (const configured of [undefined, 'node', path.join(root, 'a.ts')]) {
    user.nodePath = configured;
    await f.run('inspect');
  }
  user.nodePath = saved;
  fs.symlinkSync(user.installationPath, path.join(root, 'redirect'), 'junction');
  user.installationPath = path.join(root, 'redirect');
  await f.run('inspect');
  user.installationPath = root;
  fs.mkdirSync(path.join(root, 'scripts'));
  f.write('scripts/mcp.mjs', '');
  await f.run('inspect');
  assert.equal(f.launches, 0);
  assert.equal(f.warnings.length, 8);
});

test('metadata workflow shows counts, limitations, ranked tests and opens the exact one-based line', async (t) => {
  const f = await fixture(t);
  f.context[0].text = 'source hidden';
  f.pick = (items) => items.find((i) => i.label === 'a.test.ts:2');
  await f.run('inspect');
  assert.deepEqual(f.warnings, []);
  assert.equal(f.policy.source, false);
  assert.equal(f.policy.language, false);
  assert.equal(f.providers, 0);
  assert.deepEqual(
    f.calls.filter((c) => c.args),
    [
      { tool: 'ygg_context', args: { task: f.input, path: 'a.ts', line: 1, expectedSnapshot: 'token' } },
      { tool: 'ygg_tests', args: { path: 'a.ts', expectedSnapshot: 'token' } },
    ],
  );
  const view = JSON.stringify(f.picks);
  assert.match(view, /Candidate tests/);
  assert.match(view, /19 omitted.*partial.*truncated.*graph_limit/);
  assert.match(view, /snapshot token/);
  assert.doesNotMatch(view, /source hidden/);
  assert.equal(f.shown[0].doc.uri.fsPath, path.join(f.root, 'a.test.ts'));
  assert.deepEqual(f.shown[0].options.selection.start, new Position(1, 0));
  await f.run('refresh');
  assert.equal(f.launches, 1);
  assert.equal(f.messages.length, 1);
  f.events.policyChanged({ affectsConfiguration: () => true });
  assert.equal(f.disposed, 1);
});

test('source is separately approved and files without a line open at the beginning', async (t) => {
  const f = await fixture(t);
  await f.run('search');
  assert.deepEqual(f.choices[0], ['symbols', 'files']);
  f.user.allowSource = true;
  f.events.policyChanged({ affectsConfiguration: () => true });
  f.choice = 'text';
  f.pick = (items) => items.find((i) => i.label === 'b.ts:1');
  await f.run('search');
  assert.deepEqual(f.choices[1], ['symbols', 'files', 'text']);
  assert.equal(f.calls.find((c) => c.args?.mode === 'text').args.query, f.input);
  assert.deepEqual(f.shown[0].options.selection.start, new Position(0, 0));
  await f.run('inspect');
  const context = f.calls.find((c) => c.tool === 'ygg_context');
  assert.equal(context.args.includeSource, true);
  assert.equal(context.args.focus, 'call');
  assert.equal(f.calls.find((c) => c.tool === 'ygg_tests').args.focus, 'call');
  assert.equal(f.providers, 0);
});

test('short Unicode identifiers do not trigger a literal focus below the trigram minimum', async (t) => {
  const f = await fixture(t);
  f.user.allowSource = true;
  f.origin.text = 'export function 𐐀a() {}\n';
  f.write('a.ts', f.origin.text);
  await wait(5);
  f.origin.getWordRangeAtPosition = () => new Range(new Position(0, 16), new Position(0, 19));
  await f.run('inspect');
  for (const name of ['ygg_context', 'ygg_tests']) {
    assert.equal(f.calls.find((call) => call.tool === name).args.focus, undefined);
  }
});

test('Git access is separate and a changed comparison invalidates the selected working path', async (t) => {
  const f = await fixture(t);
  await f.run('changes');
  assert.equal(f.launches, 0);
  f.user.allowGit = true;
  f.choice = 'staged';
  f.pick = (items) => items.find((i) => i.label === 'b.ts:1');
  f.respond = (tool, args) =>
    args?.expectedComparison && response({ scope: 'staged', comparison: 'git2', items: [] }, 'git');
  await f.run('changes');
  assert.equal(f.policy.git, true);
  assert.equal(f.calls.at(-1).args.expectedComparison, 'git1');
  assert.equal(f.opened.length, 0);
});

test('path validation, bounded UTF-8 reads and current document identity reject false citations', async (t) => {
  const f = await fixture(t);
  f.write('binary', 'a\0b');
  f.write('bad', Buffer.from([0xff]));
  f.write('large', 'a'.repeat(1024 * 1024 + 1));
  fs.symlinkSync(f.root, path.join(f.root, 'link'), 'junction');
  fs.symlinkSync(path.dirname(f.root), path.join(f.root, 'parent'), 'junction');
  const proofs = citations(f.vscode, settings(f.vscode), Date.now() + 1000);
  for (const path of [
    'a/../a.ts',
    './a.ts',
    'a//a.ts',
    'a\\a.ts',
    '../a.ts',
    '/a.ts',
    'C:/a.ts',
    '\0a.ts',
    'a.ts\n',
    'binary',
    'bad',
    'large',
    'link/a.ts',
    'parent/project/a.ts',
    'a\u202ets',
  ])
    assert.throws(() => proofs.cite({ path }));
  for (const line of [null, 0, 3, 1.5, '1', -1]) assert.throws(() => proofs.cite({ path: 'a.ts', line }));
  const file = proofs.capture('a.ts');
  f.origin.text = 'same version, different bytes';
  assert.throws(() => proofs.verify(file));
  f.workspace.textDocuments[0] = document(f.origin.uri);
  assert.throws(() => proofs.verify(file));
});

test('no stale or fabricated picker target can trigger navigation', async (t) => {
  for (const [label, change] of Object.entries({
    'dirty active buffer': (f) => (f.origin.isDirty = true),
    'dirty target buffer': (f) => (f.test.isDirty = true),
    'target version': (f) => f.test.version++,
    'active version': (f) => f.origin.version++,
    'disk changed before watch': (f) => f.write('a.test.ts', 'updated'),
    'symlink swap': (f) => {
      fs.renameSync(f.test.uri.fsPath, f.test.uri.fsPath + '.old');
      if (process.platform === 'win32') fs.symlinkSync(f.root, f.test.uri.fsPath, 'junction');
      else fs.symlinkSync(f.origin.uri.fsPath, f.test.uri.fsPath);
    },
    'session disposed': (f) => f.events.rootChanged(),
    'permission revoked': (f) => (f.workspace.isTrusted = false),
    'snapshot replaced': (f) =>
      (f.respond = () => ({ ...response({ ready: true }, 'status'), snapshot: 'next' })),
    'index updating': (f) => (f.respond = () => response({ ready: false }, 'status')),
    'unexpected opened URI': (f) => (f.onOpen = () => f.origin),
    'disk changed while opening': (f) =>
      (f.onOpen = () => {
        f.write('a.test.ts', 'updated');
      }),
    'document changed while opening': (f) =>
      (f.onOpen = (doc) => {
        doc.version++;
      }),
    'session changed while opening': (f) =>
      (f.onOpen = () => {
        f.events.rootChanged();
      }),
    'forged selection': () => {},
  }))
    await t.test(label, async (t) => {
      const f = await fixture(t);
      f.test = f.open('a.test.ts');
      f.pick = (items) => {
        change(f);
        const item = items.find((i) => i.label === 'a.test.ts:2');
        return label === 'forged selection' ? { ...item } : item;
      };
      await f.run('inspect');
      assert.equal(f.picks.length, 1);
      assert.equal(f.shown.length, 0);
      if (label !== 'forged selection') assert.equal(f.warnings.length, 1);
    });
});

test('language references require user opt-in and a separate command, with exact membership for added files', async (t) => {
  const f = await fixture(t);
  await f.run('references');
  assert.equal(f.providers, 0);
  assert.equal(f.launches, 0);
  f.user.languageEvidence = true;
  await f.run('inspect');
  assert.equal(f.providers, 0);
  const other = f.open('b.ts');
  const ignored = f.open('ignored.ts');
  const test = f.open('a.test.ts');
  f.provide = () => [
    location(f.origin, 0, 16),
    location(other),
    location(other),
    location(ignored),
    location(test, 1, 0),
    location(other, 1, 2),
    location(other, 1, 4),
    location(other, -1),
    location(other, 2),
    location(other, 1, 0.5),
    { ...location(other), uri: { ...other.uri, query: 'v2' } },
    { ...location(other), uri: { ...other.uri, fragment: 'hash' } },
    { ...location(other), uri: { ...other.uri, scheme: 'untitled' } },
    { ...location(other), uri: { ...other.uri, authority: 'remote' } },
    { ...location(other), uri: uri(path.join(f.root, '..', 'outside.ts')) },
    { uri: other.uri },
    undefined,
  ];
  f.pick = (items) => items.find((i) => i.label === 'b.ts:2:4');
  await f.run('references');
  assert.equal(f.providers, 1);
  const view = JSON.stringify(f.picks.at(-1));
  assert.match(view, /2 verified · 1 additional · 13 omitted/);
  assert.match(view, /VS Code references · typescript/);
  assert.match(view, /same line as static evidence/);
  assert.doesNotMatch(view, /ignored.ts|outside.ts/);
  assert.deepEqual(
    f.calls.filter((c) => c.tool === 'ygg_search').map((c) => c.args),
    ['b.ts', 'ignored.ts'].map((query) => ({ mode: 'files', query, expectedSnapshot: 'token' })),
  );
  assert.equal(f.shown[0].doc, other);
  assert.deepEqual(f.shown[0].options.selection.start, new Position(1, 3));
});

test('same-line provider references show distinct one-based UTF-16 columns', async (t) => {
  const f = await fixture(t);
  f.write('b.ts', '// use\n😀 call(); call();\n');
  // The session only trusts files saved before it started.
  await wait(5);
  const doc = f.open('b.ts');
  f.user.languageEvidence = true;
  f.provide = () => [location(doc, 1, 3), location(doc, 1, 11)];
  for (const column of [3, 11]) {
    f.pick = (items) => {
      const rows = items.filter((item) => item.label.startsWith('b.ts:2:'));
      assert.deepEqual(
        rows.map((item) => item.label),
        ['b.ts:2:4', 'b.ts:2:12'],
      );
      return rows.find((item) => item.label === 'b.ts:2:' + (column + 1));
    };
    await f.run('references');
    assert.deepEqual(f.shown.at(-1).options.selection.start, new Position(1, column));
  }
});

test('provider failure, divergence and unsupported references preserve independently verified static rows', async (t) => {
  for (const [label, change] of Object.entries({
    error: () => {
      throw Error('PRIVATE DATA');
    },
    closed: (f, doc) => {
      doc.isClosed = true;
    },
    dirty: (f, doc) => {
      doc.isDirty = true;
    },
    version: (f, doc) => {
      doc.version++;
    },
    'buffer bytes': (f, doc) => {
      doc.text += '!';
    },
    'disk bytes': (f, doc) => {
      f.write('b.ts', doc.text + '!');
    },
    replacement: (f, doc) => {
      f.workspace.textDocuments[1] = document(doc.uri);
    },
    'word mismatch': (f, doc) => {
      doc.text = '\n   calls()';
    },
    'unsupported end': (f, doc, ref) => {
      ref.range.end.line++;
    },
    'closed before request': (f) => {
      f.workspace.textDocuments.length = 1;
    },
  }))
    await t.test(label, async (t) => {
      const f = await fixture(t);
      const other = f.open('b.ts');
      f.user.languageEvidence = true;
      f.provide = () => {
        const ref = location(other);
        change(f, other, ref);
        return [ref];
      };
      f.pick = (items) => items.find((i) => i.label === 'a.test.ts:2');
      await f.run('references');
      assert.equal(f.providers, 1);
      assert.equal(f.shown.length, 1);
      const view = JSON.stringify(f.picks);
      assert.doesNotMatch(view, /PRIVATE DATA|b.ts:2/);
      assert.match(view, /0 verified|unavailable/);
    });
});

test('a changed origin invalidates both provider and static evidence', async (t) => {
  const f = await fixture(t);
  f.user.languageEvidence = true;
  f.provide = () => {
    f.origin.version++;
    return [];
  };
  await f.run('references');
  assert.equal(f.picks.length, 0);
  assert.match(f.warnings[0], /Evidence changed/);
});

test('provider results are capped and an unresponsive provider has one outstanding request', async (t) => {
  const f = await fixture(t);
  f.user.languageEvidence = true;
  f.provide = () => Array(10000).fill(location(f.origin, 0, 16));
  await f.run('references');
  assert.match(JSON.stringify(f.picks), /9960 omitted.*limited/);
  const provider = referenceProvider(f.vscode, 5);
  f.provide = () => new Promise(() => {});
  const req = { origin: f.origin, symbol: { range: location(f.origin, 0, 16).range }, ensureCurrent() {} };
  assert.match((await provider(req)).notice, /timed out/);
  assert.match((await provider(req)).notice, /timed out/);
  assert.equal(f.providers, 2);
});

test('reacquiring after a save requires a new scan even when the watcher token has not changed', async (t) => {
  const f = await fixture(t);
  await f.run('inspect');
  await wait(10);
  f.write('a.ts', f.origin.text);
  await f.run('inspect');
  assert.equal(f.picks.length, 1);
  assert.equal(f.warnings.length, 1);
  await wait(5);
  await f.run('refresh');
  await f.run('inspect');
  assert.equal(f.picks.length, 2);
});

test('a failed explicit recovery replaces the session and obtains a fresh pin on the next command', async (t) => {
  const f = await fixture(t);
  await f.run('inspect');
  f.respond = (tool) => {
    if (f.launches === 1) {
      const state = tool === 'ygg_refresh' ? 'indexing' : 'unavailable';
      return response({ ready: false, state }, 'status');
    }
    const next =
      tool === 'ygg_status'
        ? response({ ready: true }, 'status')
        : response({ path: 'a.ts', items: tool === 'ygg_context' ? f.context : f.tests });
    return { ...next, snapshot: 'new-session' };
  };
  await f.run('inspect');
  assert.match(f.warnings[0], /Refresh the Index/);
  assert.equal(f.disposed, 0);
  await f.run('refresh');
  assert.equal(f.disposed, 1);
  assert.match(f.warnings[1], /new index session/);
  await f.run('inspect');
  assert.equal(f.launches, 2);
  assert.equal(f.picks.length, 2);
  assert.deepEqual(
    f.calls.filter(({ tool }) => tool === 'ygg_context').map(({ args }) => args.expectedSnapshot),
    ['token', 'new-session'],
  );
});

test('refresh waits out automatic indexing and covers only files saved before the new scan', async (t) => {
  const f = await fixture(t);
  await f.run('inspect');
  await wait(20);
  f.write('a.ts', f.origin.text);
  const start = f.calls.length;
  let updating = true;
  f.respond = (tool) => {
    if (tool === 'ygg_status' && updating) {
      updating = false;
      return response({ ready: false, state: 'indexing' }, 'status');
    }
  };
  await f.run('refresh');
  assert.deepEqual(
    f.calls.slice(start).map(({ tool }) => tool),
    ['ygg_status', 'ygg_status', 'ygg_refresh'],
  );
  await f.run('inspect');
  assert.equal(f.picks.length, 2);
  assert.deepEqual(f.warnings, []);
  f.respond = (tool) => {
    if (tool === 'ygg_refresh')
      return wait(20).then(() => {
        f.write('a.ts', f.origin.text);
        return response({ ready: true }, 'status');
      });
  };
  await f.run('refresh');
  await f.run('inspect');
  assert.equal(f.picks.length, 2);
  assert.match(f.warnings[0], /Evidence changed/);
  assert.equal(f.launches, 1);
});

test('cancelling the startup wait never dispatches data tools', async (t) => {
  const f = await fixture(t);
  f.respond = () => response({ ready: false, state: 'indexing' }, 'status');
  f.vscode.window.withProgress = (_, callback) => callback({}, { isCancellationRequested: true });
  await f.run('inspect');
  assert.equal(f.calls.length, 1);
  assert.equal(f.picks.length, 0);
  assert.equal(f.providers, 0);
});

test('a target edited during later provider lookups is removed before display', async (t) => {
  const f = await fixture(t);
  const other = f.open('b.ts');
  const ignored = f.open('ignored.ts');
  f.user.languageEvidence = true;
  f.provide = () => [location(other), location(ignored)];
  f.respond = (tool, args) => {
    if (args?.query === 'ignored.ts') other.version++;
  };
  await f.run('references');
  const view = JSON.stringify(f.picks);
  assert.match(view, /0 verified · 0 additional · 2 omitted · 1 conflicts/);
  assert.doesNotMatch(view, /b.ts:2/);
  assert.match(view, /a.test.ts:2/);
});

test('disposing while an input prompt is open cannot launch a new host', async (t) => {
  const f = await fixture(t);
  f.vscode.window.showInputBox = async () => {
    f.dispose();
    return f.input;
  };
  await f.run('inspect');
  assert.equal(f.launches, 0);
  assert.deepEqual(f.warnings, []);
});

test('revoking trust during a picker closes the running host and prevents navigation', async (t) => {
  const f = await fixture(t);
  f.pick = (items) => {
    f.workspace.isTrusted = false;
    return items.find((item) => item.label === 'a.test.ts:2');
  };
  await f.run('inspect');
  assert.equal(f.opened.length, 0);
  assert.equal(f.disposed, 1);
});

test('the jump uses the checked UTF-16 column even if the provider changes its range during lookup', async (t) => {
  const f = await fixture(t);
  const other = f.open('b.ts');
  const ref = location(other);
  f.user.languageEvidence = true;
  f.provide = () => [ref];
  f.respond = (tool) => {
    if (tool === 'ygg_search') ref.range.start = new Position(1, 0);
  };
  f.pick = (items) => items.find((item) => item.label === 'b.ts:2:4');
  await f.run('references');
  assert.deepEqual(f.shown[0].options.selection.start, new Position(1, 3));
});

test('late membership results do not become language evidence', async (t) => {
  const f = await fixture(t);
  const other = f.open('b.ts');
  f.user.languageEvidence = true;
  f.provide = () => [location(other)];
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  f.respond = (tool) => {
    if (tool === 'ygg_search') now += 2001;
  };
  await f.run('references');
  const view = JSON.stringify(f.picks);
  assert.doesNotMatch(view, /b.ts:2/);
  assert.match(view, /0 verified.*1 omitted.*limited/);
  assert.match(view, /a.test.ts:2/);
});

test('Git picker accepts a valid continuation past the desktop file limit', async (t) => {
  const f = await fixture(t);
  f.user.allowGit = true;
  f.choice = 'committed';
  f.pick = (items) => items.find((item) => item.label === 'Next page');
  f.respond = (tool, args) => {
    if (tool !== 'ygg_changes') return;
    const offset = args.offset ?? 0;
    return response(
      {
        scope: args.scope,
        comparison: 'git1',
        offset,
        total: 1001,
        nextOffset: offset === 1000 ? undefined : offset + 50,
        items: Array.from({ length: offset === 1000 ? 1 : 50 }, (_, i) => ({
          path: 'removed-' + (offset + i) + '.ts',
          indexed: false,
          status: 'D',
        })),
      },
      'git',
    );
  };
  await f.run('changes');
  assert.deepEqual(f.warnings, []);
  assert.equal(f.calls.filter((c) => c.tool === 'ygg_changes').at(-1).args.offset, 1000);
});

test('Git picker navigates pinned pages both ways and verifies selection before jumping', async (t) => {
  const f = await fixture(t);
  f.user.allowGit = true;
  f.choice = 'staged';
  const choices = ['Next page', 'Previous page', 'Next page', 'b.ts:1'];
  f.pick = (items) => {
    const choice = choices.shift();
    return items.find((i) => i.label === choice);
  };
  f.respond = (tool, args) => {
    if (tool !== 'ygg_changes') return;
    const offset = args.offset ?? 0;
    return response(
      {
        scope: 'staged',
        comparison: 'git1',
        offset,
        total: 2,
        nextOffset: offset ? undefined : 1,
        items: [{ path: offset ? 'b.ts' : 'a.ts', indexed: true, status: 'M' }],
      },
      'git',
    );
  };
  await f.run('changes');
  assert.deepEqual(f.warnings, []);
  assert.equal(f.shown.length, 1);
  assert.equal(f.shown[0].doc.uri.fsPath, path.join(f.root, 'b.ts'));
  const calls = f.calls.filter((c) => c.tool === 'ygg_changes');
  assert.deepEqual(
    calls.map((c) => c.args.offset ?? 0),
    [0, 1, 0, 1, 0, 0],
  );
  assert.ok(
    calls.slice(1).every((c) => c.args.expectedComparison === 'git1' && c.args.expectedSnapshot === 'token'),
  );
});

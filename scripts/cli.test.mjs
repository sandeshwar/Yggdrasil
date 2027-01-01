import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function fixture(t) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-cli-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const root = path.join(temporary, 'project');
  const cache = path.join(temporary, 'cache');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'start.ts'), "import './api';\n");
  fs.writeFileSync(path.join(root, 'api.ts'), "import './db';\nexport const port = 3000;\n");
  fs.writeFileSync(path.join(root, 'db.ts'), 'export function transaction() {}\n');
  const cli = fileURLToPath(new URL('./yggdrasil.mjs', import.meta.url));
  function exec(args, directory = cache) {
    return spawnSync(process.execPath, [cli, root, ...args], {
      encoding: 'utf8',
      env: { ...process.env, YGGDRASIL_CACHE_DIR: directory },
    });
  }
  function run(...args) {
    const { status, stderr, stdout } = exec(args);
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  }
  return { exec, run, root, cache };
}

test('persistent CLI reuses the previous process index and resolves edited sources', (t) => {
  const { run, root } = fixture(t);
  assert.equal(run('summary').files, 3);
  assert.equal(run('summary').reused, 3);
  assert.deepEqual(run('trace', 'start.ts', 'db.ts').path, ['start.ts', 'api.ts', 'db.ts']);
  assert.deepEqual(run('impact', 'db.ts').affected, [
    { path: 'api.ts', depth: 1 },
    { path: 'start.ts', depth: 2 },
  ]);
  assert.equal(run('graph', 'start.ts', '--depth', '1').nodes.length, 2);
  assert.equal(run('architecture').nodes.length, 3);
  fs.writeFileSync(path.join(root, 'api.ts'), 'export const edited = true;');
  assert.deepEqual(run('trace', 'start.ts', 'db.ts').path, []);
  assert.equal(run('search', 'symbols', 'edited')[0].path, 'api.ts');
  assert.equal(run('search', 'text', 'export const')[0].line, 1);
  assert.equal(run('search', 'files', 'db')[0].path, 'db.ts');
});

test('CLI rejects out-of-scope source reads and unsafe cache roots', (t) => {
  const { exec, root, cache } = fixture(t);
  const escaped = exec(['source', '../outside', '--no-cache']);
  assert.equal(escaped.status, 1);
  assert.equal(escaped.stdout, '');
  assert.match(escaped.stderr, /not in the active workspace/);
  assert.equal(fs.existsSync(cache), false);
  const inRepo = exec(['summary'], path.join(root, 'new-cache'));
  assert.equal(inRepo.status, 1);
  assert.match(inRepo.stderr, /outside the workspace/);
  assert.equal(fs.existsSync(path.join(root, 'new-cache')), false);
  assert.equal(exec(['summary', '--no-cache'], root).status, 0);
  assert.equal(exec(['trace', 'missing.ts', 'missing.ts', '--no-cache']).status, 1);
  assert.equal(exec(['search', 'text', 'xy']).status, 1);
});

test('only explicit type links can be excluded from impact and paths', (t) => {
  const { run, root, exec } = fixture(t);
  fs.writeFileSync(path.join(root, 'api.ts'), "import type { Row } from './db';");
  assert.equal(run('trace', 'start.ts', 'db.ts').path.length, 3);
  assert.deepEqual(run('trace', 'start.ts', 'db.ts', '--exclude-types').path, []);
  assert.deepEqual(run('impact', 'db.ts', '--exclude-types').affected, []);
  assert.notEqual(exec(['summary', '--exclude-types']).status, 0);
});

test('CSS parity returns the full report, scopes directories and leaves files and cache untouched', (t) => {
  const { root, run, cache } = fixture(t);
  fs.mkdirSync(path.join(root, 'styles'));
  const file = 'styles/card.css';
  const css = ':root { --brand: #123456; }\n.card { color: #123456; }\n';
  fs.writeFileSync(path.join(root, file), css);
  fs.writeFileSync(path.join(root, 'outside.css'), '.other { color: #234567; }');
  const report = run('css-parity');
  assert.equal(report.tool, 'css-parity');
  assert.equal(report.schemaVersion, '1.2');
  assert.equal(report.summary.stylesheetsScanned, 2);
  assert.deepEqual(run('css-parity', '', '--no-cache'), report);
  const scoped = run('css-parity', 'styles', '--no-cache');
  assert.equal(scoped.summary.stylesheetsScanned, 1);
  assert.ok(scoped.tokenInventory.colors.some((token) => token.name === '--brand'));
  const color = scoped.findings.find((item) => item.ruleId === 'hardcoded-color');
  assert.equal(color.file, file);
  assert.equal(color.line, 2);
  assert.equal(color.actual, '#123456');
  assert.ok(scoped.findings.every((item) => item.file === file));
  assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), css);
  assert.equal(fs.existsSync(cache), false);
});

test('agent options fail before indexing or creating the CLI cache', (t) => {
  const { exec, cache } = fixture(t);
  for (const args of [
    ['context', 'Explain the API', '--max-bytes', '10'],
    ['context', 'Explain the API', '--limit', '20'],
    ['tests', 'api.ts', '--depth', '2'],
    ['tests', 'api.ts', '--source', '--focus', 'ab'],
    ['tests', '../api.ts'],
    ['css-parity', '../styles'],
    ['css-parity', '/styles'],
    ['css-parity', 'node_modules'],
    ['css-parity', 'styles\\nested'],
    ['css-parity', 'styles', 'extra'],
    ['css-parity', '--limit', '1'],
    ['css-parity', '--depth', '2'],
  ]) {
    const result = exec(args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(fs.existsSync(cache), false);
  }
});

test('knowledge graph and diagnostics use indexed source and reject malformed CLI options', (t) => {
  const { run, root, exec } = fixture(t);
  fs.writeFileSync(
    path.join(root, 'api.ts'),
    "import {transaction} from './db';\nexport function save() { return transaction() }",
  );
  const feature = run('investigate', 'Where does transaction run?');
  assert.equal(feature.matches[0].path, 'db.ts');
  assert.ok(feature.imports.some((edge) => edge.from === 'api.ts' && edge.to === 'db.ts'));
  assert.notEqual(exec(['investigate', '   ']).status, 0);
  const graph = run('knowledge', 'api.ts', '2');
  assert.equal(graph.mode, 'calls');
  assert.equal(graph.edges[graph.steps[0].edge].label, 'transaction');
  const outside = exec(['knowledge', 'api.ts', '3', '--callers']);
  assert.notEqual(outside.status, 0);
  assert.equal(outside.stdout, '');
  assert.match(outside.stderr, /outside the indexed file/);
  assert.equal(run('knowledge', 'api.ts').root, graph.root);
  const callers = run('knowledge', 'db.ts', '1', '--callers');
  assert.equal(callers.edges[callers.steps[0].edge].path, 'api.ts');
  assert.equal(run('inspect', 'db.ts').direct, 1);
  assert.notEqual(exec(['timeline', 'HEAD', '101']).status, 0);
  assert.notEqual(exec(['review', '../bad']).status, 0);
  assert.notEqual(exec(['inspect', 'api.ts', '--callers']).status, 0);
});

test('compiler graph reuses fresh bindings across processes and rejects unrelated options', (t) => {
  const { run, root, exec } = fixture(t);
  fs.writeFileSync(
    path.join(root, 'api.ts'),
    'interface Port { save(): void }\nclass DB implements Port { save(){} }',
  );
  const first = run('knowledge', 'api.ts', '--semantic');
  assert.equal(first.compiler.cache, 'stored');
  assert.ok(first.edges.some((edge) => edge.kind === 'implements' && edge.line === 2));
  assert.equal(run('knowledge', 'api.ts', '--semantic').compiler.cache, 'reused');
  assert.equal(run('knowledge', 'api.ts', '--semantic', '--no-cache').compiler.cache, 'transient');
  assert.notEqual(exec(['summary', '--semantic']).status, 0);
});

test('review-architecture compares pinned trees without scanning the checkout or creating a cache', (t) => {
  const { root, run, exec, cache } = fixture(t);
  const git = (...args) => {
    const result = spawnSync(
      'git',
      [
        '-C',
        root,
        '-c',
        'user.name=QA',
        '-c',
        'user.email=qa@example.invalid',
        '-c',
        'core.hooksPath=.none',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('add', '--all');
  git('commit', '-qm', 'before');
  const first = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'api.ts'), 'export const port = 3000;');
  git('commit', '-qam', 'after');
  const last = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'api.ts'), "import './db';");
  const data = run('review-architecture');
  assert.equal(data.head, last);
  assert.equal(data.mergeBase, first);
  assert.equal(data.removed, 1);
  assert.equal(data.changes[0].target, 'db.ts');
  assert.equal(data.impact[0].path, 'start.ts');
  assert.notEqual(exec(['review-architecture', first, last, '../outside']).status, 0);
  assert.equal(fs.existsSync(cache), false);
});

test('offline architecture checks return distinct policy, violation and incomplete statuses', (t) => {
  const { root, cache } = fixture(t);
  const script = fileURLToPath(new URL('./boundaries.mjs', import.meta.url));
  const policy = path.join(root, '..', 'policy.json');
  const run = (to, severity = 'error') => {
    fs.writeFileSync(
      policy,
      JSON.stringify({ version: 1, rules: [{ id: 'ui', from: 'start.ts', to, severity }] }),
    );
    return spawnSync(process.execPath, [script, root, policy], {
      encoding: 'utf8',
      env: { ...process.env, YGGDRASIL_CACHE_DIR: cache },
    });
  };
  const failed = run('api.ts');
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(JSON.parse(failed.stdout).findings[0].line, 1);
  const warned = run('api.ts', 'warning');
  assert.equal(warned.status, 0, warned.stderr);
  assert.equal(JSON.parse(warned.stdout).warnings, 1);
  assert.equal(run('missing').status, 2);
  assert.equal(run('../outside').status, 2);
  assert.equal(fs.existsSync(cache), false);
});

test('boundary CI respects Git case handling, package directories and CommonJS exports', (t) => {
  const { root } = fixture(t);
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: root }).status, 0);
  git('init', '-q');
  const write = (name, text) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write('.gitignore', 'src/hidden/\n');
  write('src/Hidden/bad.ts', "import '../../db';");
  write('src/user.cjs', "require('dual');require('lib');");
  write('dual/package.json', '{"name":"dual","exports":{"import":"./esm.mjs","require":"./common.cjs"}}');
  write('dual/esm.mjs', '');
  write('dual/common.cjs', '');
  write('lib/package.json', '{"name":"lib"}');
  write('lib/index.js', '');
  write('lib.js', '');
  const policy = path.join(root, '..', 'policy.json');
  fs.writeFileSync(
    policy,
    JSON.stringify({
      version: 1,
      rules: ['db.ts', 'dual/common.cjs', 'lib'].map((to, i) => ({ id: 'rule' + i, from: 'src', to })),
    }),
  );
  for (const ignoreCase of [false, true]) {
    git('config', 'core.ignorecase', String(ignoreCase));
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./boundaries.mjs', import.meta.url)), root, policy],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.partial, false);
    assert.deepEqual(
      report.rules.map((r) => r.violations),
      [ignoreCase ? 0 : 1, 1, 1],
    );
  }
});

test('boundary CI includes restored directories and reports unreadable sources as incomplete', (t) => {
  const { root } = fixture(t);
  const policy = path.join(root, '..', 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ version: 1, rules: [{ id: 'no', from: 'src', to: 'db.ts' }] }));
  const source = path.join(root, 'src/inner/blocked.ts');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(path.join(root, '.gitignore'), 'src/inner/\n');
  fs.writeFileSync(path.join(root, 'src/.gitignore'), '!inner/\n');
  fs.writeFileSync(path.join(root, 'src/ok.ts'), 'export {}');
  fs.writeFileSync(source, "import '../../db'");
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  assert.ok(git('ls-files', '--others', '--exclude-standard').stdout.includes('src/inner/blocked.ts'));
  const run = () =>
    spawnSync(process.execPath, [fileURLToPath(new URL('./boundaries.mjs', import.meta.url)), root, policy], {
      encoding: 'utf8',
    });
  const initial = run();
  assert.equal(initial.status, 1, initial.stderr);
  assert.equal(JSON.parse(initial.stdout).findings[0].from, 'src/inner/blocked.ts');
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  fs.chmodSync(source, 0);
  try {
    const failed = run();
    assert.equal(failed.status, 2, failed.stderr);
    const report = JSON.parse(failed.stdout);
    assert.equal(report.partial, true);
    assert.equal(report.indexWarnings, 1);
  } finally {
    fs.chmodSync(source, 0o600);
  }
  assert.equal(run().status, 1);
});

test('boundary CI distinguishes erased require bindings from runtime shadows', (t) => {
  const { root } = fixture(t);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'types.ts'), 'export type require = string');
  for (const [name, prefix] of Object.entries({
    clause: "import type {require} from '../types'",
    specifier: "import {type require} from '../types'",
    ambient: 'declare const require: (path:string) => unknown',
    signature: 'declare function require(path:string): unknown',
    shadow: 'const require = (path:string) => path',
  }))
    fs.writeFileSync(path.join(root, 'src', name + '.cts'), prefix + ";const val=require('../db')");
  const policy = path.join(root, '..', 'boundaries.json');
  fs.writeFileSync(
    policy,
    JSON.stringify({ version: 1, rules: [{ id: 'blocked', from: 'src', to: 'db.ts' }] }),
  );
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./boundaries.mjs', import.meta.url)), root, policy],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.partial, false);
  assert.deepEqual(report.findings.map((finding) => finding.from).sort(), [
    'src/ambient.cts',
    'src/clause.cts',
    'src/signature.cts',
    'src/specifier.cts',
  ]);
});

test('sentinel CLI detects anti-reinvention in JSON and markdown and rejects tests format', (t) => {
  const { root, run, exec } = fixture(t);
  fs.writeFileSync(
    path.join(root, 'money.ts'),
    [
      'export function formatLedgerCents(cents: number, code = "USD"): string {',
      '  const neg = cents < 0;',
      '  const major = Math.floor(Math.abs(cents) / 100);',
      '  const minor = String(Math.abs(cents) % 100).padStart(2, "0");',
      '  return `${neg ? "-" : ""}${code} ${major}.${minor}`;',
      '}',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(root, 'price.ts'),
    [
      'export function renderCheckoutCents(cents: number, code = "USD"): string {',
      '  const neg = cents < 0;',
      '  const major = Math.floor(Math.abs(cents) / 100);',
      '  const minor = String(Math.abs(cents) % 100).padStart(2, "0");',
      '  return `${neg ? "-" : ""}${code} ${major}.${minor}`;',
      '}',
    ].join('\n'),
  );
  const report = run('sentinel', 'price.ts', '--no-cache');
  assert.deepEqual(report.targets, ['price.ts']);
  assert.ok(report.reinventions.some((hit) => hit.existingPath === 'money.ts'));

  const md = exec(['sentinel', 'price.ts', '--format', 'markdown', '--no-cache']);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /Architectural Sentinel/);
  assert.match(md.stdout, /renderCheckoutCents/);
  assert.match(md.stdout, /formatLedgerCents/);

  assert.notEqual(exec(['sentinel', 'price.ts', '--format', 'tests', '--no-cache']).status, 0);
});

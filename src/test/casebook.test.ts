// @vitest-environment node
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, unlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index';
import { validate } from '../main/validation';
import { redactCase, caseNoteLimit } from '../shared/recall';
import { rankHypotheses } from '../renderer/assistant/hypotheses';
import type { Evidence } from '../renderer/assistant/agent';

it('keeps saved cases separate from reusable memory, rechecks the index and revision on write and preserves stale links as history', () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'casebook-')));
  const root = join(tmp, 'checkout');
  mkdirSync(root);
  const path = 'server.ts';
  const file = join(root, path);
  writeFileSync(file, 'export function parse() {return "hello"}');
  const open = () => new WorkspaceIndex(root, join(tmp, 'index.sqlite'));
  let db = open();
  try {
    const { updated: generation } = db.refresh();
    const base = { type: 'recall', workspace: 'project' } as const;
    const q = { ...base, generation, scope: 'cases' } as const;
    const draft = {
      title: 'Parsing error',
      note: 'Check parser\nCookie: session=secret',
      refs: [{ path, line: 1 }],
    };
    const [entry] = db.recall({ ...q, action: 'save', draft });
    expect(entry).toMatchObject({
      title: draft.title,
      note: 'Check parser\n[credential removed]',
      refs: [{ path, line: 1, state: 'current' }],
    });
    expect(db.recall({ ...base, action: 'list' })).toEqual([]);
    db.close();
    db = open();
    expect(db.recall({ ...q, action: 'list' })).toEqual([entry]);
    const [memo] = db.recall({ ...base, generation, action: 'save', draft: { ...draft, note: entry.note } });
    expect(memo.id).not.toBe(entry.id);
    writeFileSync(file, 'export function parse(){return "another value"}');
    expect(() => db.recall({ ...q, action: 'save', draft })).toThrow(/referenced file changed/);
    const changed = db.refresh();
    expect(() => db.recall({ ...q, action: 'save', draft })).toThrow(/index changed/);
    expect(() => db.recall({ ...base, generation, action: 'save', draft })).toThrow(/index changed/);
    expect(db.recall({ ...q, generation: changed.updated, action: 'list' })[0].refs[0].state).toBe('changed');
    unlinkSync(file);
    const latest = { ...q, generation: db.refresh().updated };
    expect(db.recall({ ...latest, action: 'list' })[0].refs[0].state).toBe('missing');
    expect(db.recall({ ...latest, action: 'delete', id: entry.id })).toEqual([]);
    expect(db.recall({ ...base, action: 'list' })[0].id).toBe(memo.id);
    expect(() => db.recall({ ...latest, action: 'save', draft })).toThrow(/indexed/);
  } finally {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
it('refuses invalid scopes, oversized notes, unbound generations and invalid saved locations', () => {
  const q = { type: 'recall', workspace: 'local', scope: 'cases', generation: 1, action: 'save' };
  const draft = { title: 'Timeout', note: '', refs: [{ path: 'api.ts', line: 1 }] };
  expect(() => validate({ ...q, draft })).not.toThrow();
  for (const options of [
    { generation: undefined },
    { generation: -1 },
    { scope: 'arbitrary' },
    { draft: { ...draft, note: 'x'.repeat(caseNoteLimit + 1) } },
    { draft: { ...draft, refs: [{ path: '../oops', line: 1 }] } },
    { draft: { ...draft, refs: [] } },
  ])
    expect(() => validate({ ...q, draft, ...options })).toThrow();
});
it('masks common credentials in previews and persistence without retaining fragments on repeated masking', () => {
  const sensitive = [
    'Authorization: Bearer verysecret',
    'api_key=verysecret',
    '{"password":"verysecret"}',
    'SessionToken=verysecret',
    'ghp_verysecret',
    'https://user:verysecret@project.dev',
    'sk-verysecret',
    'Bearer verysecret',
    'pass\u0000word=verysecret',
    '-----BEGIN RSA PRIVATE KEY-----\nverysecret\n-----END RSA PRIVATE KEY-----',
  ];
  for (const note of sensitive) {
    const masked = redactCase('Useful context\n' + note);
    expect(masked).toContain('Useful context');
    expect(masked).not.toContain('verysecret');
    expect(redactCase(masked)).toBe(masked);
  }
  expect(redactCase('Check token expiry')).toBe('Check token expiry');
});
function evidence(path: string, text: string): Evidence {
  return { path, line: 1, why: 'Mapped', test: path.includes('test'), sample: { path, text, start: 1 } };
}
it('orders matching source and nearby edits above the first caller, keeps inferred causes below reported ones and offers counterchecks', () => {
  const items = [
    evidence('run.ts', 'checkout()'),
    evidence('order.ts', 'return order.total;'),
    evidence('other.ts', 'order.total'),
    evidence('order.test.ts', 'assert(order.total)'),
    evidence('last.ts', '// order.total'),
  ];
  const ranked = rankHypotheses(
    'Missing value',
    items,
    items.slice(0, 2),
    [{ path: 'order.ts', line: 2, text: 'Changed', git: true }],
    [{ path: 'run.ts', line: 1, text: 'run calls checkout', to: 'order.ts' }],
  );
  expect(ranked.map((item) => item.path)).toEqual(['order.ts', 'run.ts', 'other.ts']);
  expect(ranked[0]).toMatchObject({
    related: { path: 'run.ts' },
    support: expect.arrayContaining(['Changed']),
  });
  expect(ranked[0].challenge).toMatch(/receiver/);
  expect(rankHypotheses('Missing value', [items[4]], [], [], [])[0].support).toEqual(['Mapped']);
  expect(rankHypotheses('Assertion failure', [items[3]], [], [], [])[0].claim).toMatch(/test setup/);
  expect(rankHypotheses('Timeout', [], [], [], [])).toEqual([]);
});

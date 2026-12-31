// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { readEvidence } from '../shared/evidence/read.js';
import { sameWord, stem, wordPattern } from '../shared/words.js';

const files: Record<string, string> = {
  'src/session/expiry.ts': 'export function expireSession() {}\n// drop idle login after a timeout\n',
  'src/session/store.ts': 'export function saveSession() {}\n',
  'src/cart/total.ts': 'export function total() {}\n// a timeout is mentioned once\n',
  'src/bird.ts': 'export const a = 1;\n// flamingo umbrella protocol\n',
  'tests/expiry.test.ts': "import { expireSession } from '../src/session/expiry';\nexpireSession();\n",
};
let root = '';
let index: WorkspaceIndex | undefined;
function open() {
  root = fs.realpathSync.native(fs.mkdtempSync(join(os.tmpdir(), 'rank-')));
  for (const [path, body] of Object.entries(files)) {
    fs.mkdirSync(join(root, path, '..'), { recursive: true });
    fs.writeFileSync(join(root, path), body);
  }
  index = new WorkspaceIndex(root, ':memory:');
  index.refresh();
  return index;
}
afterEach(() => {
  index?.close();
  index = undefined;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('question ranking', () => {
  it('puts the file covering most words first in both adapters', async () => {
    const db = open();
    const browser = await MemoryIndex.build({
      name: 'rank',
      skipped: 0,
      files: new Map(Object.entries(files).map(([path, body]) => [path, new Blob([body])])),
    });
    for (const query of ['where does an idle session expire', 'session timeout']) {
      expect(db.rank(query, 5)[0].path).toBe('src/session/expiry.ts');
      expect(browser.rank(query, 5)[0].path).toBe('src/session/expiry.ts');
    }
    expect(db.rank('session timeout', 5, 'src/cart').map((hit) => hit.path)).toEqual(['src/cart/total.ts']);
    expect(db.rank('  ', 5)).toEqual([]);
    expect(db.rank('100% "quoted" OR (a*', 5)).toEqual(expect.any(Array));
    expect(browser.rank('100% "quoted" OR (a*', 5)).toEqual(expect.any(Array));
  });

  it('does not reveal body matches to an agent without source permission', () => {
    const db = open();
    const task = { type: 'context', task: 'flamingo umbrella protocol' } as const;
    const full = { ...task, includeSource: true };
    expect(JSON.stringify(readEvidence(db, task, false, () => {}))).not.toContain('bird.ts');
    expect(JSON.stringify(readEvidence(db, full, true, () => {}))).toContain('bird.ts');
    const search = { type: 'search', mode: 'semantic', query: 'flamingo umbrella protocol' } as const;
    // Vectors of whole files must not answer a request that may only see names.
    const permitted = readEvidence(db, search, true, () => {}).data;
    expect(permitted).toMatchObject({ basis: 'source', items: [{ path: 'src/bird.ts', line: 2 }] });
    const names = readEvidence(db, search, false, () => {}).data;
    expect(names).toMatchObject({ basis: 'names' });
    expect(JSON.stringify(names)).not.toContain('bird.ts');
  });

  it('matches whole words in names and text but not parts of longer ones', () => {
    const found = (root: string, text: string) => text.search(wordPattern(root)) >= 0;
    for (const text of ['sign in', 'signIn()', 'reSign', 'SIGN_IN', 'signed', 'signing_key', 'user.sign'])
      expect(found('sign', text), text).toBe(true);
    for (const text of ['Signature', 'pullSignals', 'design', 'DESIGN', 'assignment'])
      expect(found('sign', text), text).toBe(false);
    expect(found(stem('logging'), 'logger')).toBe(true);
    expect(found('größe', 'die Größe')).toBe(true);
    expect(found('a*(', 'x a*( y')).toBe(true);
    expect(sameWord('expiry', stem('expire'))).toBe(true);
    expect(sameWord('signature', 'sign')).toBe(false);
  });
});

// @vitest-environment node
import { it, expect, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { profileKey, protect, reveal } from '../main/protection.js';
import { identity } from '../main/team.js';
import { WorkspaceIndex } from '../main/core/index.js';

const dirs: string[] = [];
function folder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'protection-')));
  dirs.push(root);
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
it('refuses basic_text and locks an enrolled profile if the OS key cannot be read', () => {
  const dir = folder();
  const backend = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'basic_text',
    encryptString: (text: string) => Buffer.from(text.split('').reverse().join('')),
    decryptString: (value: Buffer) => value.toString().split('').reverse().join(''),
  };
  expect(profileKey(dir, backend, 'linux')).toBeUndefined();
  backend.getSelectedStorageBackend = () => 'gnome_libsecret';
  const key = profileKey(dir, backend, 'linux');
  expect(key).toBeInstanceOf(Uint8Array);
  expect(profileKey(dir, backend, 'linux')).toEqual(key);
  const first = protect(key, 'alpha', 'private');
  expect(protect(key, 'alpha', 'private')).not.toEqual(first);
  expect(reveal(key, 'alpha', first)).toBe('private');
  expect(() => reveal(key, 'beta', first)).toThrow();
  backend.isEncryptionAvailable = () => false;
  expect(profileKey(dir, backend, 'linux')).toBe('locked');
  backend.isEncryptionAvailable = () => true;
  writeFileSync(join(dir, 'notes-key.os'), 'unavailable');
  expect(profileKey(dir, backend, 'linux')).toBe('locked');
});
it('preserves the public identity on migration and rejects silent key replacement', () => {
  const dir = folder();
  const original = identity(dir);
  const key = randomBytes(32);
  expect(identity(dir, key).key).toBe(original.key);
  expect(readFileSync(join(dir, 'review-identity.pem'), 'utf8')).not.toContain('PRIVATE KEY');
  expect(identity(dir, key).key).toBe(original.key);
  expect(() => identity(dir, randomBytes(32))).toThrow();
  expect(() => identity(dir)).toThrow();
});
it('upgrades both Auri stores, checks keys before deletion and fails closed on changed records', () => {
  const root = folder(),
    db = join(folder(), 'test.sqlite');
  writeFileSync(join(root, 'a.ts'), 'export const one = 1;');
  const key = randomBytes(32);
  const legacy = new WorkspaceIndex(root, db);
  const generation = legacy.refresh().updated;
  const q = { type: 'recall', generation, workspace: 'w' } as const;
  const draft = {
    title: 'A private root cause',
    note: 'A private follow-up',
    refs: [{ path: 'a.ts', line: 1 }],
  };
  const [note] = legacy.recall({ ...q, action: 'save', draft });
  const [saved] = legacy.recall({ ...q, scope: 'cases', action: 'save', draft });
  legacy.close();
  const secure = new WorkspaceIndex(root, db, key);
  expect(secure.recall({ ...q, action: 'list' })).toEqual([note]);
  expect(secure.recall({ ...q, action: 'list', scope: 'cases' })).toEqual([saved]);
  secure.recall({ ...q, scope: 'cases', action: 'save', draft });
  secure.close();
  for (const missing of [undefined, randomBytes(32)]) {
    const locked = new WorkspaceIndex(root, db, missing);
    expect(() => locked.recall({ ...q, action: 'delete', id: note.id })).toThrow(/Unlock/);
    expect(locked.summary().files).toBe(1);
    locked.close();
  }
  const inspect = new DatabaseSync(db);
  try {
    for (const table of ['auri_cases', 'auri_memory']) {
      const values = JSON.stringify(inspect.prepare('SELECT * FROM ' + table).all());
      expect(values).not.toMatch(/private|a\.ts/);
      expect(values).toContain('yg1.');
    }
    inspect.exec('UPDATE auri_memory SET note=(SELECT note FROM auri_cases LIMIT 1)');
  } finally {
    inspect.close();
  }
  const altered = new WorkspaceIndex(root, db, key);
  try {
    expect(() => altered.recall({ ...q, action: 'list' })).toThrow(/Protected profile/);
  } finally {
    altered.close();
  }
});

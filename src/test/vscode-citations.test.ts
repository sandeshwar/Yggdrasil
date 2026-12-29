import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';

const { citations } = createRequire(import.meta.url)('../../extensions/vscode/files.cjs');
const file = (fsPath: string) => ({ scheme: 'file', fsPath, toString: () => pathToFileURL(fsPath).href });

it('charges a rejected VS Code file once per picker and rechecks the clean selection', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), 'ygg-citations-')));
  const body = 'saveRecord()\n'.repeat(8).padEnd(512 * 1024, ' ');
  const dirty = { uri: file(join(root, 'a.ts')), isDirty: true, version: 1, getText: () => body };
  const clean = { uri: file(join(root, 'b.ts')), isDirty: false, version: 1, getText: () => 'saveRecord()' };
  const vscode = { Uri: { file }, workspace: { textDocuments: [dirty, clean] } };
  const open = vi.spyOn(fs, 'openSync');
  try {
    fs.writeFileSync(dirty.uri.fsPath, body);
    fs.writeFileSync(clean.uri.fsPath, clean.getText());
    open.mockClear();
    const proofs = citations(vscode, { root }, Infinity);
    for (let line = 1; line <= 8; line++)
      expect(() => proofs.cite({ path: 'a.ts', line })).toThrow(/Evidence changed/);
    expect(open.mock.calls.filter(([path]) => path === dirty.uri.fsPath).length).toBeLessThanOrEqual(1);
    const selected = proofs.cite({ path: 'b.ts', line: 1 });
    proofs.verify(selected.file);
    clean.version++;
    expect(() => proofs.verify(selected.file)).toThrow(/Evidence changed/);
    dirty.isDirty = false;
    const next = citations(vscode, { root }, Infinity);
    expect(next.cite({ path: 'a.ts', line: 8 }).line).toBe(8);
  } finally {
    open.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

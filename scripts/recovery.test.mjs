// Terminate a subprocess between atomic file installs to exercise the real startup journal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { EditJournal } from '../dist-electron/main/main/assistant/journal.js';

const child = String.raw`
import fs from 'node:fs';
import {join} from 'node:path';
import {prepareEdit,commitBatch} from './dist-electron/main/main/assistant/edits.js';
import {EditJournal} from './dist-electron/main/main/assistant/journal.js';
const [root,profile]=process.argv.slice(1);
const changes=['a.ts','b.ts'].map((file,i)=>{
  const before=fs.readFileSync(join(root,file),'utf8');
  return prepareEdit(root,file,before,1,{before,after:'export const changed='+i+';',reason:'fixture'},before).change;
});
const original=fs.renameSync;
fs.renameSync=(from,to)=>{
  original(from,to);
  if(to===join(root,'a.ts'))process.exit(42);
};
commitBatch(changes,new EditJournal(profile));
`;
for (const mode of ['restore', 'keep', 'conflict'])
  test('interrupted Auri edit · ' + mode, () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'recovery-')));
    const root = join(tmp, 'checkout'),
      profile = join(tmp, 'profile');
    try {
      mkdirSync(root);
      mkdirSync(profile);
      const a = join(root, 'a.ts'),
        b = join(root, 'b.ts');
      const text = 'export const value=0;';
      writeFileSync(a, text);
      writeFileSync(b, text);
      const proc = spawnSync(process.execPath, ['--input-type=module', '-e', child, root, profile], {
        encoding: 'utf8',
        timeout: 20000,
      });
      assert.equal(proc.status, 42, proc.stderr);
      const journal = new EditJournal(profile);
      assert.equal(journal.read().length, 2);
      assert(!readFileSync(journal.file, 'utf8').includes('export const'));
      assert.equal(readFileSync(a, 'utf8'), 'export const changed=0;');
      assert.equal(readFileSync(b, 'utf8'), text);
      if (mode === 'conflict') {
        writeFileSync(b, 'updated by user');
        assert.throws(() => journal.recover(true), /manual inspection/);
        assert.equal(readFileSync(b, 'utf8'), 'updated by user');
        assert.equal(readFileSync(a, 'utf8'), 'export const changed=0;');
        assert.equal(journal.read().length, 2);
      } else {
        journal.recover(mode === 'restore');
        assert.equal(readFileSync(a, 'utf8'), mode === 'restore' ? text : 'export const changed=0;');
        assert.equal(readFileSync(b, 'utf8'), text);
        assert.deepEqual(readdirSync(root).sort(), ['a.ts', 'b.ts']);
        assert.equal(journal.read(), undefined);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
  });

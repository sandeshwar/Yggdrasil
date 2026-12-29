import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitBatch, prepareEdit, verifyChanges, type Change } from '../main/assistant/edits.js';
import { EditJournal } from '../main/assistant/journal.js';

const roots: string[] = [];

function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'auri-batch-')));
  roots.push(root);
  const file = 'example.ts';
  const source = 'const x = 1;\r\nexport { x };\r\n';
  const absolute = path.join(root, file);
  fs.writeFileSync(absolute, '\uFEFF' + source);
  if (process.platform !== 'win32') fs.chmodSync(absolute, 0o751);
  return prepareEdit(
    root,
    file,
    source.replaceAll('\r\n', '\n'),
    1,
    {
      before: 'const x = 1;',
      after: 'const x = 2;',
      reason: 'Change x',
    },
    source,
  ).change;
}

function assertFiles(changes: Change[], phase: 'before' | 'after') {
  for (const change of changes) {
    expect(fs.readdirSync(change.root)).toEqual([change.file]);
    expect(fs.readFileSync(change.absolute, 'utf8')).toBe(change[phase]);
    expect(fs.statSync(change.absolute).mode & 0o777).toBe(change.mode);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('coordinated edits', () => {
  it('applies and undoes identical relative paths in five roots, preserving modes, BOM and CRLF', () => {
    const changes = Array.from({ length: 5 }, fixture);
    const undo = commitBatch(changes);
    expect(undo.map((file) => file.absolute)).toEqual(changes.map((file) => file.absolute));
    expect(changes[0].after).toBe('\uFEFFconst x = 2;\r\nexport { x };\r\n');
    assertFiles(changes, 'after');
    expect(() => verifyChanges(changes)).toThrow(/changed/);
    const redo = commitBatch(undo);
    assertFiles(changes, 'before');
    verifyChanges(redo);
  });

  it('checks count, duplicate physical files and destination before writing', () => {
    const a = fixture(),
      b = fixture();
    expect(() => commitBatch([])).toThrow(/one and five/);
    expect(() => commitBatch(Array(6).fill(a))).toThrow(/one and five/);
    expect(() => commitBatch([a, { ...a, id: b.id }])).toThrow(/same file/);
    expect(() => commitBatch([{ ...a, absolute: b.absolute }])).toThrow(/changed/);
    assertFiles([a, b], 'before');
  });

  it('refuses stale undo without staging or replacing any file', () => {
    const first = fixture(),
      last = fixture();
    const undo = commitBatch([first, last]);
    fs.writeFileSync(last.absolute, 'outside edit');
    const open = vi.spyOn(fs, 'openSync');
    const rename = vi.spyOn(fs, 'renameSync');
    expect(() => commitBatch(undo)).toThrow(/changed/);
    expect(open.mock.calls.some(([, flags]) => flags === 'wx')).toBe(false);
    expect(rename).not.toHaveBeenCalled();
    expect(fs.readFileSync(last.absolute, 'utf8')).toBe('outside edit');
    assertFiles([first], 'after');
  });

  it.skipIf(process.platform === 'win32')(
    'refuses mode changes, hard links and symlink substitutions',
    () => {
      const first = fixture(),
        last = fixture();
      fs.chmodSync(last.absolute, 0o700);
      expect(() => commitBatch([first, last])).toThrow(/changed/);
      const moved = last.absolute + '.old';
      fs.renameSync(last.absolute, moved);
      fs.linkSync(moved, last.absolute);
      expect(() => commitBatch([first, last])).toThrow(/ordinary/);
      fs.unlinkSync(last.absolute);
      fs.symlinkSync(moved, last.absolute);
      expect(() => commitBatch([first, last])).toThrow(/symbolic/);
      expect(fs.readFileSync(moved, 'utf8')).toBe(last.before);
      assertFiles([first], 'before');
    },
  );

  it('cleans up after a late staging error before any rename', () => {
    const files = [fixture(), fixture()];
    const sync = fs.fsyncSync;
    let writes = 0;
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (++writes === 4) throw new Error('disk full');
      sync(fd);
    });
    const rename = vi.spyOn(fs, 'renameSync');
    expect(() => commitBatch(files)).toThrow(/disk full/);
    expect(rename).not.toHaveBeenCalled();
    assertFiles(files, 'before');
  });

  it('restores installed files in reverse order after a later failure', () => {
    const files = [fixture(), fixture(), fixture()];
    const rename = fs.renameSync;
    const calls = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === files[2].absolute) throw new Error('rename failed');
      rename(from, to);
    });
    expect(() => commitBatch(files)).toThrow(/were restored/);
    expect(calls.mock.calls.map(([, to]) => to)).toEqual([0, 1, 2, 1, 0].map((i) => files[i].absolute));
    assertFiles(files, 'before');
  });

  it.each([false, true])('retries a rolled-back undo with external edit = %s', (external) => {
    const files = [fixture(), fixture()];
    const undo = commitBatch(files);
    const rename = fs.renameSync;
    const calls = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === files[1].absolute) throw new Error('temporary lock');
      rename(from, to);
    });
    expect(() => commitBatch(undo)).toThrow(/were restored/);
    calls.mockRestore();
    assertFiles(files, 'after');
    if (external) {
      fs.writeFileSync(files[0].absolute, 'outside edit');
      expect(() => commitBatch(undo)).toThrow(/changed/);
      expect(fs.readFileSync(files[0].absolute, 'utf8')).toBe('outside edit');
      assertFiles([files[1]], 'after');
    } else {
      commitBatch(undo);
      assertFiles(files, 'before');
    }
  });

  it('checks the next destination again after each rename', () => {
    const first = fixture(),
      last = fixture();
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to);
      if (to === first.absolute) fs.writeFileSync(last.absolute, 'outside edit');
    });
    expect(() => commitBatch([first, last])).toThrow(/were restored/);
    assertFiles([first], 'before');
    expect(fs.readdirSync(last.root)).toEqual([last.file]);
    expect(fs.readFileSync(last.absolute, 'utf8')).toBe('outside edit');
  });

  it('retains a private recovery copy when the filesystem refuses rollback', () => {
    const first = fixture(),
      last = fixture();
    const rename = fs.renameSync;
    let installed = false;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (installed) throw new Error('filesystem locked');
      rename(from, to);
      installed = true;
    });
    expect(() => commitBatch([first, last])).toThrow(/Rollback incomplete/);
    expect(fs.readFileSync(first.absolute, 'utf8')).toBe(first.after);
    const copies = fs.readdirSync(first.root).filter((name) => name !== first.file);
    expect(copies).toHaveLength(1);
    const recovery = path.join(first.root, copies[0]);
    expect(fs.readFileSync(recovery, 'utf8')).toBe(first.before);
    if (process.platform !== 'win32') expect(fs.statSync(recovery).mode & 0o777).toBe(0o600);
    assertFiles([last], 'before');
  });

  it.skipIf(process.platform === 'win32')('keeps a failed restart recovery private and retryable', () => {
    const changes = [fixture(), fixture()];
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'auri-journal-'));
    roots.push(profile);
    const journal = new EditJournal(profile);
    const original = fs.renameSync;
    const rename = vi
      .spyOn(fs, 'renameSync')
      .mockImplementationOnce(original)
      .mockImplementation(() => {
        throw new Error('filesystem locked');
      });
    expect(() => commitBatch(changes, journal)).toThrow(/Rollback incomplete/);
    const backup = journal.read()![0].original.name;
    expect(() => journal.recover(true)).toThrow(/locked/);
    expect(fs.statSync(backup).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(backup, 'utf8')).toBe(changes[0].before);
    rename.mockRestore();
    journal.recover(true);
    assertFiles(changes, 'before');
    expect(journal.read()).toBeUndefined();
  });

  it.each([true, false])(
    'protects pending destinations from single-file Apply and Undo (restore = %s)',
    (restore) => {
      const first = fixture();
      const [undo] = commitBatch([fixture()]);
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'auri-journal-'));
      roots.push(profile);
      const journal = new EditJournal(profile);
      const original = fs.renameSync;
      const rename = vi
        .spyOn(fs, 'renameSync')
        .mockImplementationOnce(original)
        .mockImplementation(() => {
          throw new Error('filesystem locked');
        });
      expect(() => commitBatch([first, undo], journal)).toThrow(/Rollback incomplete/);
      rename.mockRestore();
      const edit = prepareEdit(
        first.root,
        first.file,
        'const x = 2;',
        1,
        { before: 'x = 2', after: 'x = 3', reason: 'Change x' },
        first.after.slice(1),
      ).change;
      expect(() => commitBatch([edit], journal)).toThrow(/awaits recovery/);
      expect(() => commitBatch([undo], journal)).toThrow(/awaits recovery/);
      const unrelated = fixture();
      commitBatch(commitBatch([unrelated], journal), journal);
      assertFiles([unrelated], 'before');
      // The second destination may disappear individually or with its checkout.
      // Neither case should disable unrelated edits or weaken recovery checks.
      for (const absent of [undo.absolute, undo.root]) {
        const moved = path.join(profile, 'offline');
        fs.renameSync(absent, moved);
        try {
          expect(() => commitBatch([edit], journal)).toThrow(/awaits recovery/);
          const other = fixture();
          const reverse = commitBatch([other], journal);
          assertFiles([other], 'after');
          commitBatch(reverse, journal);
          assertFiles([other], 'before');
          expect(() => journal.recover(restore)).toThrow();
          expect(fs.existsSync(journal.file)).toBe(true);
          expect(fs.readFileSync(first.absolute, 'utf8')).toBe(first.after);
        } finally {
          fs.renameSync(moved, absent);
        }
      }
      journal.recover(restore);
      expect(journal.read()).toBeUndefined();
      assertFiles([first], restore ? 'before' : 'after');
      assertFiles([undo], 'before');
    },
  );

  it('keeps an outside edit, reports the recovery file and continues other rollbacks', () => {
    const first = fixture(),
      second = fixture(),
      last = fixture();
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === last.absolute) {
        fs.writeFileSync(second.absolute, 'outside edit');
        throw new Error('rename failed');
      }
      rename(from, to);
    });
    const error = (() => {
      try {
        commitBatch([first, second, last]);
      } catch (e) {
        return String(e);
      }
      throw new Error('Unexpected success');
    })();
    expect(error).toContain('Rollback incomplete');
    expect(error).toContain(second.absolute);
    const copies = fs.readdirSync(second.root).filter((name) => name !== second.file);
    expect(copies).toHaveLength(1);
    const recovery = path.join(second.root, copies[0]);
    expect(error).toContain(recovery);
    expect(fs.readFileSync(recovery, 'utf8')).toBe(second.before);
    if (process.platform !== 'win32') expect(fs.statSync(recovery).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(second.absolute, 'utf8')).toBe('outside edit');
    assertFiles([first, last], 'before');
  });
});

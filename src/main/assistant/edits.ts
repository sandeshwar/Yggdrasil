import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkedPath, readText, signature } from '../core/files.js';
import { compare } from '../analysis/compare.js';
import { MAX_BYTES, EXCLUDED_DIRS, EXCLUDED_FILE } from '../../shared/exclusions.js';
import type { Proposal } from './provider.js';
import type { Suggestion } from '../../shared/assistant.js';

export interface Change {
  root: string;
  file: string;
  before: string;
  after: string;
  id: string;
  mode: number;
  inode: number;
  device: number;
}

function snapshot(root: string, file: string) {
  if (
    file.split('/').some((name) => EXCLUDED_DIRS.has(name.toLowerCase())) ||
    EXCLUDED_FILE.test(path.basename(file))
  )
    throw new Error('Excluded file.');
  const absolute = checkedPath(root, file);
  const stat = fs.lstatSync(absolute);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    !(stat.mode & 0o200) ||
    stat.size > MAX_BYTES ||
    stat.mode & 0o7000 ||
    (process.getuid && process.getuid() !== stat.uid)
  )
    throw new Error('Only ordinary, unlinked files owned by you can be edited.');
  fs.accessSync(absolute, fs.constants.W_OK);
  const text = readText(root, file, signature(stat));
  if (signature(fs.lstatSync(absolute)) !== signature(stat)) throw new Error('File changed while reading.');
  const bom = stat.size === Buffer.byteLength(text) + 3;
  return { absolute, text, bom, mode: stat.mode & 0o777, inode: stat.ino, device: stat.dev, gid: stat.gid };
}
export function prepareEdit(
  root: string,
  file: string,
  excerpt: string,
  start: number,
  proposal: Proposal,
  expected: string,
) {
  const { text, bom, mode, inode, device } = snapshot(root, file);
  if (text !== expected) throw new Error('The file changed. Refresh before requesting a new fix.');
  if (
    !excerpt ||
    !excerpt.includes(proposal.before) ||
    text
      .split(/\r\n?|\n/)
      .slice(start - 1, start - 1 + excerpt.split('\n').length)
      .join('\n') !== excerpt
  )
    throw new Error('The suggestion does not exactly match the shared lines.');
  if (/\r(?!\n)/.test(text) || (/\r\n/.test(text) && /(^|[^\r])\n/.test(text)))
    throw new Error('Mixed or unsupported line endings. Apply the edit manually.');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const before = proposal.before.replace(/\r\n?|\n/g, eol),
    after = proposal.after.replace(/\r\n?|\n/g, eol);
  const at = text.indexOf(before);
  if (!before.trim() || at < 0 || at !== text.lastIndexOf(before) || before === after)
    throw new Error('The replacement needs one unique match in this file.');
  const changed = text.slice(0, at) + after + text.slice(at + before.length);
  const prefix = bom ? '\uFEFF' : '';
  if (
    !changed.trim() ||
    Buffer.byteLength(prefix + changed) > MAX_BYTES ||
    Buffer.from(changed).toString() !== changed
  )
    throw new Error('Invalid file size or encoding.');
  const diff = compare(text, changed);
  if (diff.truncated || (!diff.additions && !diff.deletions) || diff.additions + diff.deletions > 300)
    throw new Error('Ask for a smaller edit that can be fully previewed.');
  const id = randomUUID();
  const change: Change = {
    root,
    file,
    before: prefix + text,
    after: prefix + changed,
    id,
    mode,
    inode,
    device,
  };
  const suggestion: Suggestion = { id, path: file, reason: proposal.reason, diff };
  return { change, suggestion };
}
// Only a previously reviewed, main-process-owned snapshot can be committed.
// Use an exclusive sibling file so a failed write never truncates the original.
export function commitEdit(change: Change): Change {
  const { root, file, before, after, mode } = change;
  function verify() {
    const current = snapshot(root, file);
    if (
      (current.bom ? '\uFEFF' : '') + current.text !== before ||
      current.mode !== mode ||
      current.inode !== change.inode ||
      current.device !== change.device
    )
      throw new Error('The file changed on disk. No edit was applied.');
    return current;
  }
  const { absolute, gid } = verify();
  const temp = path.join(path.dirname(absolute), '.auri-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx', 0o600);
  let moved = false;
  let staged: fs.Stats;
  try {
    try {
      if (process.platform === 'linux' && fs.readlinkSync('/proc/self/fd/' + fd) !== temp)
        throw new Error('Directory moved.');
      fs.writeFileSync(fd, after, 'utf8');
      if (process.platform !== 'win32' && fs.fstatSync(fd).gid !== gid)
        throw new Error('Cannot preserve the file group.');
      fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
      staged = fs.fstatSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    verify();
    const replacement = fs.lstatSync(temp);
    if (
      !replacement.isFile() ||
      replacement.nlink !== 1 ||
      replacement.dev !== staged.dev ||
      signature(staged) !== signature(replacement)
    )
      throw new Error('Staged edit changed. No edit applied.');
    fs.renameSync(temp, absolute);
    moved = true;
  } finally {
    if (!moved) fs.unlinkSync(temp);
  }
  return { ...change, before: after, after: before, inode: staged.ino, device: staged.dev };
}

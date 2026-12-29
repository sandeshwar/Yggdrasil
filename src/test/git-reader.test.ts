import { expect, it, vi } from 'vitest';
import { GitLimitError, reader, readListing, type ReadGit } from '../main/analysis/gitReader';
import { readHistory } from '../main/analysis/historyReader';
import { countPage, readDiff } from '../main/analysis/review';

const before = 'a'.repeat(40);
const after = 'b'.repeat(40);
const raw = ':100644 100644 ' + before + ' ' + after + ' ';
const rename = raw + 'R100\0before.ts\0after.ts\0';

function overflow(prefix: string): ReadGit {
  return () => {
    throw new GitLimitError('output', Buffer.from(prefix));
  };
}

it('keeps only complete raw diff entries when Git overflows between rename fields', () => {
  for (const suffix of [
    raw + 'M\0unfinished',
    raw + 'R100\0',
    raw + 'R100\0old.ts\0part',
    raw + 'R100\0incomplete',
  ]) {
    const result = readDiff(overflow(rename + suffix), [], 'failed');
    expect(result.truncated).toBe(true);
    expect(result.changes).toMatchObject([
      {
        previous: before,
        current: after,
        allowed: true,
        file: { path: 'after.ts', oldPath: 'before.ts', status: 'R', countPending: true },
      },
    ]);
  }
  // Without a confirmed output overflow, the exact same incomplete input is invalid.
  expect(() => readDiff(() => rename.slice(0, -1), [], 'failed')).toThrow(/unexpected comparison/);
});

it('avoids repository ordering and numstat while preserving scope and excluded rename boundaries', () => {
  const git = vi.fn<ReadGit>(() => raw + 'R100\0vendor/private.ts\0open.ts\0');
  const result = readDiff(git, ['--find-renames=60%', before, after, '--', '.'], 'failed');
  expect(git).toHaveBeenCalledTimes(1);
  const [args] = git.mock.calls[0];
  expect(args).not.toContain('--numstat');
  expect(args).toContain('-O/dev/null');
  expect(args.slice(-4)).toEqual([before, after, '--', '.']);
  expect(result.truncated).toBe(false);
  expect(result.changes[0].file).toMatchObject({ path: 'open.ts', status: 'A', countPending: true });
  expect(result.changes[0].file.oldPath).toBeUndefined();
});

it('keeps metadata on a count timeout and batches repeated objects only once on retry', () => {
  const { changes } = readDiff(() => rename + raw + 'M\0other.ts\0', [], 'failed');
  const git = reader('.');
  const read = vi
    .spyOn(git, 'pageBlobs')
    .mockImplementationOnce(() => {
      throw new GitLimitError('timeout');
    })
    .mockReturnValue({
      text: new Map([
        [before, 'one\ntwo\n'],
        [after, 'one\nthree\nfour\n'],
      ]),
      binary: new Set(),
    });
  countPage(git, changes);
  expect(changes.map(({ file }) => file.countPending)).toEqual([true, true]);
  countPage(git, changes);
  expect(read.mock.calls).toEqual([[[before, after]], [[before, after]]]);
  for (const { file } of changes)
    expect(file).toMatchObject({ additions: 2, deletions: 1, countPending: false });
});

it('drops an unfinished index path and never converts a failed or empty read into a clean scan', () => {
  const row = 'H 100644 ' + before + ' 0\tfile.ts\0';
  expect(readListing(overflow(row + '? incomplete'), [], 'failed')).toEqual({ raw: row, truncated: true });
  expect(() => readListing(overflow('unfinished'), [], 'failed')).toThrow(GitLimitError);
  const git = vi.fn<ReadGit>(() => {
    throw new Error('unavailable');
  });
  expect(() => readDiff(git, [], 'failed')).toThrow('unavailable');
  expect(git).toHaveBeenCalledTimes(1);
});

it.each(['output', 'timeout'] as const)(
  'retries a shorter history after a Git %s limit and exposes only complete commits',
  (reason) => {
    const header = ['', after, before, 'Author', '2025-05-01T12:34:56Z', 'Latest', ''].join('\0');
    const log = header + raw + 'M\0src/one.ts\0' + '1\t2\tsrc/one.ts\0';
    const git = vi
      .fn<ReadGit>()
      .mockImplementationOnce(() => {
        throw new GitLimitError(reason, Buffer.from(log + header + 'partial'));
      })
      .mockReturnValueOnce(log);
    const history = readHistory(git, after, 'src/', 2, 'failed', 'malformed');
    expect(git.mock.calls[0][0]).toContain('--max-count=3');
    expect(git.mock.calls[1][0]).toContain('--max-count=1');
    expect(git.mock.calls[1][0].slice(-3)).toEqual([after, '--', 'src/']);
    expect(history.header()?.hash).toBe(after);
    expect([...history.changes('src')]).toMatchObject([{ path: 'src/one.ts', additions: 1, deletions: 2 }]);
    expect(history.header()).toBeUndefined();
    expect(history.reducedWindow).toBe(true);
    expect(history.truncated).toBe(false);
    expect(() => readHistory(overflow(log + header), after, '.', 1, 'failed', 'malformed')).toThrow(
      GitLimitError,
    );
  },
);

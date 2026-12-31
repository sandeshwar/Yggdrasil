import type { Gaps, Unresolved } from './unresolved.js';
import { validRef } from './review.js';

export type AffectedQuery = { type: 'affected'; base?: string };
export type ChangedFile = {
  path: string;
  oldPath?: string;
  status: 'A' | 'D' | 'M' | 'R' | 'T';
  /** Changed top-level names. Absent if the whole file was treated as changed. */
  symbols?: string[];
  /** Only comments, formatting or declaration order changed. */
  unchanged?: true;
};
export type AffectedFile = {
  path: string;
  depth: number;
  line: number;
  /** Declarations in this file that use a changed one, directly or not. */
  symbols: { name: string; line: number }[];
  from: string;
  wholeFile?: true;
};
export type AffectedTest = { path: string; depth: number; line: number; from: string; uncertain?: true };
export type AffectedResult = {
  base: string;
  /** The checked out commit. Files on disk can differ from it. */
  head: string;
  mergeBase: string;
  changed: ChangedFile[];
  affected: AffectedFile[];
  tests: AffectedTest[];
  /** Imports that still name a deleted or renamed file. */
  broken: Unresolved[];
  /** Changed files whose effect cannot be followed through imports. */
  untraced: {
    path: string;
    reason: 'config' | 'no_imports' | 'unindexed' | 'skipped_folder';
    /** Changed files in a skipped folder, which are not part of changed. */
    files?: number;
  }[];
  gaps?: Gaps;
  truncated: boolean;
};

export function isAffectedQuery(q: { base?: unknown }) {
  return q.base === undefined || validRef(q.base);
}

export const untracedReasons = {
  config: 'Project configuration. It can affect every file.',
  no_imports: 'Nothing imports this file, so its users are unknown.',
  unindexed: 'Not in the index, so its users are unknown.',
  skipped_folder: 'The index skips this folder. Only files that import from it directly are followed.',
};

const code = (text: string) => '`' + text.replace(/`/g, "'") + '`';
function list<T>(items: T[], limit: number, row: (item: T) => string) {
  const rows = items.slice(0, limit).map((item) => '- ' + row(item));
  if (items.length > limit) rows.push('- and ' + (items.length - limit) + ' more');
  return rows;
}

/** A summary for a pull request comment or a terminal. */
export function affectedMarkdown(data: AffectedResult) {
  const { changed, affected, tests, broken, untraced, gaps } = data;
  const users = affected.filter((item) => !tests.some((test) => test.path === item.path));
  const skipped = untraced.reduce((n, item) => n + (item.files ?? 0), 0);
  const lines = [
    '### Affected by this change',
    '',
    `${changed.length} changed files${skipped ? ` and ${skipped} in skipped folders` : ''}, ${users.length} files that use them, ${tests.length} tests to run.`,
  ];
  const section = (title: string, rows: string[]) => {
    if (rows.length) lines.push('', '**' + title + '**', '', ...rows);
  };
  section(
    'Broken imports',
    list(broken, 20, (item) => code(item.path + ':' + item.line) + ' still imports ' + code(item.specifier)),
  );
  section(
    'Tests to run',
    list(tests, 20, (item) => code(item.path) + (item.uncertain ? ' (may be a test helper)' : '')),
  );
  section(
    'Changed',
    list(changed, 20, (item) => {
      const names = item.symbols?.slice(0, 8).map(code).join(', ');
      const detail = item.unchanged ? 'no code change' : names || (item.symbols ? '' : 'whole file');
      return code(item.path) + (detail ? ': ' + detail : '');
    }),
  );
  section(
    'Used by',
    list(users, 20, (item) => {
      const names = item.symbols.slice(0, 5).map((s) => code(s.name));
      return code(item.path + ':' + item.line) + (names.length ? ' in ' + names.join(', ') : '');
    }),
  );
  section('Check by hand', [
    ...list(untraced, 10, (item) => code(item.path) + ': ' + untracedReasons[item.reason]),
    ...(gaps?.possible ?? [])
      .map(
        (item) =>
          code(item.path + ':' + item.line) + ' imports ' + code(item.specifier) + ', which was not found.',
      )
      .map((row) => '- ' + row),
    ...(data.truncated ? ['- The change is too large to follow completely.'] : []),
  ]);
  return lines.join('\n') + '\n';
}

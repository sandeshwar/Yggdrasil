import { HASH, included, regular, type ReadGit } from './gitReader.js';

const clean = (value: string, limit: number) =>
  value.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ').slice(0, limit);

const historyFormat = '--format=%x00%H%x00%P%x00%an%x00%aI%x00%s';

export const within = (path: string, dir: string) => (!dir || path.startsWith(dir + '/')) && included(path);

// First-parent history counts merges once. Raw modes distinguish submodule
// pointers from ordinary files even when Git reports nonzero line counts.
export function readHistory(
  git: ReadGit,
  head: string,
  scope: string,
  limit: number,
  failure: string,
  malformed: string,
) {
  const log = git(
    [
      '-c',
      'log.showRoot=false',
      'log',
      '--max-count=' + (limit + 1),
      '--first-parent',
      '--full-history',
      '--diff-merges=first-parent',
      historyFormat,
      '--raw',
      '--numstat',
      '--abbrev=12',
      '-z',
      '--find-renames=60%',
      '-l200',
      '--no-notes',
      '--no-decorate',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--ignore-submodules=all',
      '--relative',
      head,
      '--',
      scope,
    ],
    failure,
  );
  return new HistoryReader(log, limit, malformed);
}

export class HistoryReader {
  private readonly records: string[];
  private cursor = 0;
  private visits = 0;
  truncated = false;
  skipped = 0;
  constructor(
    raw: string,
    private limit: number,
    private malformed: string,
  ) {
    if (raw && !raw.endsWith('\0')) throw new Error(malformed);
    this.records = raw.split('\0');
  }
  peek() {
    return this.records[this.cursor];
  }
  take() {
    if (this.cursor >= this.records.length - 1) throw new Error(this.malformed);
    return this.records[this.cursor++];
  }
  header() {
    if (this.cursor === this.records.length - 1) return;
    if (this.take() !== '') throw new Error(this.malformed);
    const hash = this.take(),
      parents = this.take(),
      author = this.take(),
      date = this.take(),
      subject = this.take();
    if (!HASH.test(hash) || !Number.isFinite(Date.parse(date))) throw new Error(this.malformed);
    // Initial imports and shallow boundaries are snapshots, not transitions.
    if (!parents) return;
    const ids = parents.split(' ');
    if (!ids.every((id) => HASH.test(id))) throw new Error(this.malformed);
    if (this.visits++ === this.limit) {
      this.truncated = true;
      return;
    }
    return { hash, parent: ids[0], date, subject: clean(subject, 350), author: clean(author, 120) };
  }
  numstat() {
    const stat = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(this.take());
    if (!stat || (stat[1] === '-') !== (stat[2] === '-')) throw new Error(this.malformed);
    // With -z, a rename carries two distinct NUL-terminated path fields.
    const previous = stat[3] ? undefined : this.take();
    const path = stat[3] || this.take();
    const binary = stat[1] === '-';
    const additions = binary ? 0 : Number(stat[1]);
    const deletions = binary ? 0 : Number(stat[2]);
    if (!path || previous === '' || !Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions))
      throw new Error(this.malformed);
    return { previous, path, binary, additions, deletions };
  }
  // Pair the raw and numstat sections before exposing either endpoint.
  *changes(dir: string) {
    const changes: { before: string; after: string; from?: string; path: string }[] = [];
    while (this.peek().startsWith(':') || this.peek().startsWith('\n:')) {
      const meta = /^\n?:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ (A|M|T|D|R\d{1,3})$/.exec(this.take());
      if (!meta) throw new Error(this.malformed);
      const from = meta[3][0] === 'R' ? this.take() : undefined;
      const path = this.take();
      if (!path || from === '') throw new Error(this.malformed);
      changes.push({ before: meta[1], after: meta[2], from, path });
    }
    for (const { before, after, from, path } of changes) {
      const stats = this.numstat();
      if (stats.previous !== from || stats.path !== path) throw new Error(this.malformed);
      const prior = regular(before) && within(from ?? path, dir);
      const next = regular(after) && within(path, dir);
      if (!prior && !next) {
        this.skipped++;
        continue;
      }
      const boundary = (!prior && before !== '000000') || (!next && after !== '000000');
      yield {
        path: next ? path : (from ?? path),
        oldPath: prior && next ? from : undefined,
        status: !prior ? ('A' as const) : !next ? ('D' as const) : from ? ('R' as const) : ('M' as const),
        boundary,
        binary: stats.binary,
        additions: boundary ? 0 : stats.additions,
        deletions: boundary ? 0 : stats.deletions,
      };
    }
  }
}

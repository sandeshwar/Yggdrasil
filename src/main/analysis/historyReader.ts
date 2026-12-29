import { HASH } from './gitReader.js';

const clean = (value: string, limit: number) =>
  value.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ').slice(0, limit);

export const historyFormat = '--format=%x00%H%x00%P%x00%an%x00%aI%x00%s';

// Timeline reads numstats directly. Time machine consumes raw mode records
// between each header and the matching numstats.
export class HistoryReader {
  private readonly records: string[];
  private cursor = 0;
  private visits = 0;
  truncated = false;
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
}

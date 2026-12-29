import { Directory } from './directory.js';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { boardLimit, validNote, type BoardEvent } from '../../shared/board.js';
import { catalogId, validDefinition, type CatalogSymbol } from '../../shared/catalog.js';
import { hubRevision, hubTerm, type HubProject, type HubResult, type ServerBoard } from '../../shared/hub.js';
import { looksLikeTest } from '../../shared/reports/index.js';
import { Failure, type Principal } from './access.js';

function requireInput(ok: unknown, status = 400): asserts ok {
  if (!ok) throw new Failure(status);
}
const count = (n: unknown, limit: number): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= limit;

// Only the current generation is visible. A failed publisher can leave staging
// rows, never half an index. Garbage collection reclaims them in bounded chunks.
export class HubStore {
  private db: DatabaseSync;
  readonly directory: Directory;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.directory = new Directory(this.db);
    this.db.exec(`
   PRAGMA busy_timeout=2500;
   PRAGMA journal_mode=WAL;
   PRAGMA secure_delete=ON;
   CREATE TABLE IF NOT EXISTS generations (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, owner TEXT NOT NULL, revision TEXT NOT NULL,
    files INTEGER NOT NULL, expected INTEGER NOT NULL, symbols INTEGER NOT NULL DEFAULT 0,
    published INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL, previous TEXT NOT NULL, partial INTEGER NOT NULL, digest TEXT NOT NULL
   );
   CREATE UNIQUE INDEX IF NOT EXISTS current_generation ON generations(project) WHERE published>0;
   CREATE INDEX IF NOT EXISTS active_uploads ON generations(project,expires);
   CREATE TABLE IF NOT EXISTS definitions (
    generation TEXT NOT NULL, name TEXT NOT NULL, folded TEXT NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL, test INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS lookup ON definitions(generation,folded,test,path,line);
   CREATE TABLE IF NOT EXISTS reviews(sequence INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, at INTEGER NOT NULL, path TEXT NOT NULL, body TEXT NOT NULL, event_id TEXT);
   CREATE INDEX IF NOT EXISTS activity ON reviews(project,sequence);
   CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, project TEXT NOT NULL);
  `);
    // Older databases only recorded the sequence, which can be reused after
    // restoring a backup. Assign immutable identities to their existing rows too.
    if (
      !this.db
        .prepare('PRAGMA table_info(reviews)')
        .all()
        .some((row) => row.name === 'event_id')
    )
      this.db.exec('ALTER TABLE reviews ADD COLUMN event_id TEXT');
    this.db.exec('UPDATE reviews SET event_id=lower(hex(randomblob(16))) WHERE event_id IS NULL');
  }
  close() {
    this.db.close();
  }
  private record(actor: string, action: string, project: string) {
    this.db
      .prepare('INSERT INTO audit(at,actor,action,project) VALUES(?,?,?,?)')
      .run(Date.now(), actor, action, project);
  }
  cleanup(days: number) {
    const now = Date.now(),
      cutoff = now - days * 86400000;
    this.db.prepare('DELETE FROM reviews WHERE at<?').run(cutoff);
    this.db.prepare('DELETE FROM audit WHERE at<?').run(cutoff);
    // A live replacement needs its predecessor to stay current until commit or abort.
    this.db
      .prepare(
        `UPDATE generations AS prior SET published=0,expires=0
        WHERE published>0 AND published<? AND NOT EXISTS (
          SELECT 1 FROM generations AS stage
          WHERE stage.project=prior.project AND stage.previous=prior.id AND stage.published=0 AND stage.expires>?
        )`,
      )
      .run(cutoff, now);
    const old = this.db
      .prepare('SELECT id FROM generations WHERE published=0 AND expires<? LIMIT 1')
      .get(now);
    if (old) {
      const result = this.db
        .prepare(
          'DELETE FROM definitions WHERE rowid IN (SELECT rowid FROM definitions WHERE generation=? LIMIT 5000)',
        )
        .run(String(old.id));
      if (!result.changes) this.db.prepare('DELETE FROM generations WHERE id=?').run(String(old.id));
    }
  }
  private search(actor: Principal, term: unknown, filter: unknown): HubResult {
    requireInput(hubTerm(term) && typeof filter === 'string');
    requireInput(!filter || actor.projects.includes(filter), 403);
    const projectInfo = this.db.prepare(
      'SELECT project AS id,files,symbols,published,revision,partial FROM generations WHERE project=? AND published>0',
    );
    const projects: HubProject[] = [];
    for (const id of actor.projects) {
      const row = projectInfo.get(id);
      if (row)
        projects.push({
          id,
          files: Number(row.files),
          symbols: Number(row.symbols),
          published: Number(row.published),
          revision: String(row.revision),
          partial: !!row.partial,
        });
    }
    const prefix = term.trim().toLowerCase();
    const hits: HubResult['hits'] = [];
    if (prefix) {
      // Cap even very broad prefix searches per project. A global ORDER BY
      // across the grants can otherwise create a sort over millions of rows.
      const rows = this.db.prepare(`SELECT name,path,line,folded,test FROM definitions
      WHERE generation=(SELECT id FROM generations WHERE project=? AND published>0)
        AND folded>=? AND folded<=? ORDER BY folded,test,path,line LIMIT 81`);
      type Match = HubResult['hits'][number] & { folded: string; test: number };
      const matches: Match[] = [];
      const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      const compare = (a: Match, b: Match) =>
        order(a.folded, b.folded) ||
        a.test - b.test ||
        order(a.path, b.path) ||
        a.line - b.line ||
        order(a.project, b.project);
      for (const project of filter ? [filter] : actor.projects) {
        for (const row of rows.iterate(project, prefix, prefix + String.fromCodePoint(0x10ffff))) {
          matches.push({
            project,
            name: String(row.name),
            path: String(row.path),
            line: Number(row.line),
            folded: String(row.folded),
            test: Number(row.test),
          });
        }
        matches.sort(compare);
        if (matches.length > 81) matches.length = 81;
      }
      for (const { project, name, path, line } of matches) hits.push({ project, name, path, line });
    }
    return { account: actor.name, projects, hits: hits.slice(0, 80), more: hits.length > 80 };
  }
  private dispatch(actor: Principal, request: unknown): unknown {
    requireInput(request && typeof request === 'object');
    const {
      kind,
      project,
      term,
      generation,
      revision,
      files,
      expected,
      offset,
      definitions,
      previous,
      previousId,
      change,
      partial,
      cursor,
      boardRevision,
      digest,
    } = request as Record<string, unknown>;
    if (kind === 'search') return this.search(actor, term, project);
    requireInput(catalogId(project));
    const role = actor.role(project);
    requireInput(role, 403);
    const now = Date.now();
    if (kind === 'audit') {
      requireInput(role === 'reviewer', 403);
      return this.db
        .prepare('SELECT at,actor,action FROM audit WHERE project=? ORDER BY id DESC LIMIT 100')
        .all(project);
    }
    if (kind === 'board' || kind === 'post') {
      requireInput(role !== 'publisher', 403);
      const members = actor.members(project);
      const team = { project, role, name: actor.name, members };
      requireInput(count(cursor, Number.MAX_SAFE_INTEGER));
      if (kind === 'post') {
        requireInput(
          role !== 'viewer' &&
            validNote(change) &&
            change.author === actor.name &&
            count(previous, Number.MAX_SAFE_INTEGER),
        );
        requireInput(
          members.some((m) => m.name === change.assignee && m.role === 'reviewer'),
          403,
        );
        requireInput(
          change.state !== 'Reviewed' || (role === 'reviewer' && actor.name === change.assignee),
          403,
        );
        const row = this.db
          .prepare(
            'SELECT sequence,body,event_id FROM (SELECT sequence,body,path,event_id FROM reviews WHERE project=? ORDER BY sequence DESC LIMIT ?) WHERE path=? ORDER BY sequence DESC LIMIT 1',
          )
          .get(project, boardLimit, change.path);
        requireInput(previous === (row?.sequence ?? 0) && previousId === row?.event_id, 409);
        requireInput(
          change.state === 'Requested' || (row && JSON.parse(String(row.body)).version === change.version),
          409,
        );
        const { author, path, line, version, state, note, assignee } = change;
        const body = JSON.stringify({ author, path, line, version, state, note, assignee });
        this.db
          .prepare(
            'INSERT INTO reviews(project,at,path,body,event_id) VALUES(?,?,?,?,lower(hex(randomblob(16))))',
          )
          .run(project, now, path, body);
        this.record(actor.name, state, project);
      }
      // Hash the whole ordered window, including interior records that can
      // expire independently if the server clock was adjusted.
      const window = this.db
        .prepare(
          `SELECT max(sequence) AS last, group_concat(event_id, '' ORDER BY sequence) AS ids
          FROM (SELECT sequence,event_id FROM reviews WHERE project=? ORDER BY sequence DESC LIMIT ?)`,
        )
        .get(project, boardLimit)!;
      const currentRevision = createHash('sha256')
        .update(String(window.ids ?? ''))
        .digest('hex');
      if (kind === 'board' && cursor && window.last === cursor && boardRevision === currentRevision)
        return {
          team,
          events: [],
          cursor,
          boardRevision: currentRevision,
          unchanged: true,
        } satisfies ServerBoard;
      const events: BoardEvent[] = [];
      for (const row of this.db
        .prepare(
          'SELECT sequence,at,body,event_id FROM reviews WHERE project=? ORDER BY sequence DESC LIMIT ?',
        )
        .iterate(project, boardLimit)) {
        events.push({
          ...JSON.parse(String(row.body)),
          sequence: Number(row.sequence),
          eventId: String(row.event_id),
          at: Number(row.at),
        });
      }
      const latest = events[0]?.sequence ?? 0;
      return {
        team,
        events: events.reverse(),
        cursor: latest,
        boardRevision: currentRevision,
      } satisfies ServerBoard;
    }
    requireInput(role === 'publisher', 403);
    const current = () =>
      String(
        this.db.prepare('SELECT id FROM generations WHERE project=? AND published>0').get(project)?.id ?? '',
      );
    if (kind === 'begin') {
      requireInput(
        hubRevision(revision) &&
          count(files, 10000000) &&
          count(expected, 5000000) &&
          typeof partial === 'boolean',
      );
      requireInput(
        !this.db
          .prepare('SELECT 1 FROM generations WHERE project=? AND published=0 AND expires>?')
          .get(project, now),
        409,
      );
      const fingerprint = digest ?? '';
      requireInput(typeof fingerprint === 'string' && (!fingerprint || /^[a-f0-9]{64}$/.test(fingerprint)));
      if (fingerprint) {
        const same = this.db
          .prepare(
            'SELECT id FROM generations WHERE project=? AND owner=? AND published>0 AND revision=? AND files=? AND symbols=? AND partial=? AND digest=?',
          )
          .get(project, actor.name, revision, files, expected, Number(partial), fingerprint);
        if (same) {
          this.db.prepare('UPDATE generations SET published=? WHERE id=?').run(now, String(same.id));
          this.record(actor.name, 'reuse', project);
          return { unchanged: true, revision, symbols: expected };
        }
      }
      const id = randomUUID();
      this.db
        .prepare(
          'INSERT INTO generations(id,project,owner,revision,files,expected,expires,previous,partial,digest) VALUES(?,?,?,?,?,?,?,?,?,?)',
        )
        .run(
          id,
          project,
          actor.name,
          revision,
          files,
          expected,
          now + 900000,
          current(),
          Number(partial),
          fingerprint,
        );
      this.record(actor.name, 'begin', project);
      return { generation: id };
    }
    requireInput(typeof generation === 'string' && generation.length === 36);
    const stage = this.db
      .prepare('SELECT * FROM generations WHERE id=? AND project=? AND owner=? AND published=0 AND expires>?')
      .get(generation, project, actor.name, now);
    requireInput(stage, 409);
    if (kind === 'abort') {
      this.db.prepare('UPDATE generations SET expires=0 WHERE id=?').run(generation);
      this.record(actor.name, 'abort', project);
      return { aborted: true };
    }
    requireInput(stage.previous === current(), 409);
    if (kind === 'append') {
      requireInput(
        Array.isArray(definitions) &&
          definitions.length > 0 &&
          definitions.length <= 1000 &&
          definitions.every(validDefinition),
      );
      requireInput(
        count(offset, 5000000) &&
          offset === stage.symbols &&
          offset + definitions.length <= Number(stage.expected),
        409,
      );
      const insert = this.db.prepare('INSERT INTO definitions VALUES(?,?,?,?,?,?)');
      for (const { name, path, line } of definitions as CatalogSymbol[])
        insert.run(generation, name, name.toLowerCase(), path, line, Number(looksLikeTest(path)));
      const next = offset + definitions.length;
      this.db
        .prepare('UPDATE generations SET symbols=?,expires=? WHERE id=?')
        .run(next, now + 900000, generation);
      return { offset: next };
    }
    requireInput(kind === 'commit');
    requireInput(stage.symbols === stage.expected, 409);
    this.db
      .prepare('UPDATE generations SET published=0,expires=0 WHERE project=? AND published>0')
      .run(project);
    this.db.prepare('UPDATE generations SET published=? WHERE id=?').run(now, generation);
    this.record(actor.name, 'publish', project);
    return { published: now, revision: stage.revision, symbols: stage.symbols };
  }
  run(actor: Principal, request: unknown) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.dispatch(actor, request);
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

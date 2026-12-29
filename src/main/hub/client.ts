import { constants, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { catalogId, validDefinition } from '../../shared/catalog.js';
import { hubName, hubTerm, hubRevision, type HubResult, type ServerBoard } from '../../shared/hub.js';
import { boardLimit, validNote, type BoardSnapshot, type BoardRequest } from '../../shared/board.js';

export type Connection = { endpoint: string; token: string; project: string };
const invalid = 'Choose a trusted private connection file with a service address, project and token.';
export function privateFile(file: string, limit: number, roots: string[] = []) {
  const path = realpathSync.native(file);
  const stat = lstatSync(file);
  if (
    !stat.isFile() ||
    stat.size > limit ||
    stat.nlink !== 1 ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)) ||
    roots.some((root) => {
      const part = relative(realpathSync.native(root), path);
      return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
    })
  )
    throw new Error(invalid);
  return readFileSync(path, { flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0), encoding: 'utf8' });
}
export function connection(file: string, roots?: string[]): Connection {
  try {
    const { endpoint, token, project } = JSON.parse(privateFile(file, 16384, roots));
    const url = new URL(endpoint);
    if (
      typeof endpoint !== 'string' ||
      endpoint.length > 400 ||
      url.origin !== endpoint ||
      url.username ||
      url.password ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      typeof token !== 'string' ||
      !/^[\w.~-]{32,8192}$/.test(token) ||
      !catalogId(project)
    )
      throw new Error(invalid);
    return { endpoint, token, project };
  } catch {
    throw new Error(invalid);
  }
}
const bad = 'Invalid response from team service.';
export class Client {
  private stop = new AbortController();
  private history: Pick<ServerBoard, 'events' | 'boardRevision'> = { events: [], boardRevision: '' };
  readonly room = randomUUID();
  constructor(private config: Connection) {}
  close() {
    this.stop.abort();
  }
  async send(request: object, signal?: AbortSignal): Promise<unknown> {
    const signals = [this.stop.signal, AbortSignal.timeout(15000)];
    if (signal) signals.push(signal);
    const response = await fetch(this.config.endpoint + '/v1', {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.config.token },
      body: JSON.stringify(request),
      signal: AbortSignal.any(signals),
    }).catch(() => {
      throw new Error('Team service unavailable. Check the connection and try again.');
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status))
        throw new Error('Team access denied. Check permissions or renew the connection.');
      if (response.status === 409)
        throw new Error('Team state changed. Refresh and retry with the current version.');
      throw new Error('Team service could not complete the request (' + response.status + ').');
    }
    const reader = response.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > 8 * 1024 * 1024) {
        await reader.cancel();
        throw new Error(bad);
      }
      chunks.push(value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new Error(bad);
    }
  }
  async search(term: string, project: string, signal?: AbortSignal): Promise<HubResult> {
    if (!hubTerm(term) || (project !== '' && !catalogId(project))) throw new Error('Invalid team search.');
    const data = (await this.send({ kind: 'search', term, project }, signal)) as HubResult;
    if (
      !data ||
      !hubName(data.account) ||
      !Array.isArray(data.projects) ||
      data.projects.length > 500 ||
      !Array.isArray(data.hits) ||
      data.hits.length > 80 ||
      typeof data.more !== 'boolean'
    )
      throw new Error(bad);
    const ids = new Set<string>();
    const projects = data.projects.map((p) => {
      if (
        !p ||
        !catalogId(p.id) ||
        ids.has(p.id) ||
        !hubRevision(p.revision) ||
        ![p.files, p.symbols, p.published].every((n) => Number.isSafeInteger(n) && n >= 0) ||
        typeof p.partial !== 'boolean'
      )
        throw new Error(bad);
      ids.add(p.id);
      const { id, files, symbols, published, partial, revision } = p;
      return { id, files, symbols, published, partial, revision };
    });
    const hits = data.hits.map((d) => {
      if (!validDefinition(d) || !ids.has(d.project) || (project && project !== d.project))
        throw new Error(bad);
      const { name, line, path, project: repo } = d;
      return { name, line, path, project: repo };
    });
    return { account: data.account, hits, projects, more: data.more };
  }
  async board(req?: Extract<BoardRequest, { kind: 'publish' }>): Promise<BoardSnapshot> {
    const project = this.config.project;
    if (req && (this.room !== req.room || !validNote(req.change)))
      throw new Error('Review connection changed.');
    const cached = this.history;
    const cursor = cached.events[cached.events.length - 1]?.sequence ?? 0;
    const data = (await this.send(
      req
        ? {
            kind: 'post',
            project,
            cursor: 0,
            previous: req.previous,
            previousId: req.previousId,
            change: req.change,
          }
        : { kind: 'board', project, cursor, boardRevision: cached.boardRevision },
    )) as ServerBoard;
    if (
      !data ||
      typeof data.boardRevision !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.boardRevision) ||
      data.team?.project !== project ||
      !Array.isArray(data.team.members) ||
      data.team.members.length > 500 ||
      !Array.isArray(data.events) ||
      data.events.length > boardLimit
    )
      throw new Error(bad);
    const members = data.team.members.map((m) => {
      if (!m || !hubName(m.name) || !['contributor', 'viewer', 'reviewer'].includes(m.role))
        throw new Error(bad);
      return { name: m.name, role: m.role };
    });
    const me = members.find((m) => m.name === data.team.name && m.role === data.team.role);
    if (!me) throw new Error(bad);
    let previous = 0;
    const events = data.events.map((row) => {
      if (
        !validNote(row) ||
        typeof row.eventId !== 'string' ||
        !/^[a-f0-9]{32}$/.test(row.eventId) ||
        !Number.isSafeInteger(row.sequence) ||
        row.sequence <= previous ||
        !Number.isSafeInteger(row.at) ||
        row.at < 1 ||
        row.at > 8640000000000000
      )
        throw new Error(bad);
      previous = row.sequence;
      const { sequence, eventId, author, path, line, version, state, note, assignee, at } = row;
      return { sequence, eventId, author, path, line, version, state, note, assignee, at };
    });
    if (data.unchanged) {
      if (
        req ||
        !cursor ||
        data.cursor !== cursor ||
        data.boardRevision !== cached.boardRevision ||
        events.length
      )
        throw new Error(bad);
    } else if (data.cursor !== previous) throw new Error(bad);
    const next = data.unchanged ? cached.events : events;
    if (!this.stop.signal.aborted && (req || this.history === cached))
      this.history = { events: next, boardRevision: data.boardRevision };
    return { room: this.room, name: project, team: { ...me, project, members, central: true }, events: next };
  }
}

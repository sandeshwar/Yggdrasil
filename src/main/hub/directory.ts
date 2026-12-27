import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { Failure } from './access.js';
import { hubName } from '../../shared/hub.js';

const userSchema = 'urn:ietf:params:scim:schemas:core:2.0:User';
const listSchema = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export type DirectoryUser = { id: string; userName: string; externalId: string; active: boolean };
type Command = {
  userName?: string;
  externalId?: string;
  active?: boolean;
  Operations?: { op: string; path?: string; value: unknown }[];
};

// Keep immutable identifiers, even after deletion. A new hire must not inherit
// review history merely because an email or display name was reassigned.
export class Directory {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS directory (
     id TEXT PRIMARY KEY,userName TEXT UNIQUE NOT NULL COLLATE NOCASE,externalId TEXT UNIQUE NOT NULL,
     active INTEGER NOT NULL,removed INTEGER DEFAULT 0 NOT NULL);`);
  }
  list(): DirectoryUser[] {
    return this.db
      .prepare('SELECT id,userName,externalId,active FROM directory WHERE removed=0 ORDER BY rowid')
      .all()
      .map((r) => ({
        id: String(r.id),
        userName: String(r.userName),
        externalId: String(r.externalId),
        active: !!r.active,
      }));
  }
  request(url: string, method: string, input: unknown, validate: (users: DirectoryUser[]) => void) {
    const target = new URL(url, 'http://127.0.0.1');
    const resource = /^\/scim\/v2\/Users(?:\/([0-9a-f-]{36}))?$/.exec(target.pathname);
    if (!resource) throw new Failure(404);
    const id = resource[1];
    const users = this.list();
    const one = users.find((u) => u.id === id);
    if (id && !one) throw new Failure(404);
    const present = (u: DirectoryUser) => ({
      schemas: [userSchema],
      ...u,
      meta: { resourceType: 'User', location: '/scim/v2/Users/' + u.id },
    });
    if (method === 'GET') {
      if (one) return { status: 200, body: present(one) };
      const filter = target.searchParams.get('filter');
      const match = filter && /^(userName|externalId) eq "([^"]+)"$/i.exec(filter);
      if (filter && !match) throw new Failure(400);
      const selected = match
        ? users.filter((u) =>
            match[1].toLowerCase() === 'username'
              ? u.userName.toLowerCase() === match[2].toLowerCase()
              : u.externalId === match[2],
          )
        : users;
      const first = Number(target.searchParams.get('startIndex') ?? 1);
      const count = Number(target.searchParams.get('count') ?? 100);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || first < 1 || count < 0)
        throw new Failure(400);
      const rows = selected.slice(first - 1, first - 1 + Math.min(100, count)).map(present);
      return {
        status: 200,
        body: {
          schemas: [listSchema],
          totalResults: selected.length,
          startIndex: first,
          itemsPerPage: rows.length,
          Resources: rows,
        },
      };
    }
    const item = input as Command;
    if (method === 'POST' && !id) {
      if (
        !item ||
        !hubName(item.userName) ||
        typeof item.externalId !== 'string' ||
        !item.externalId ||
        item.externalId.length > 512 ||
        /[\x00-\x1f]/.test(item.externalId) ||
        (item.active !== undefined && typeof item.active !== 'boolean')
      )
        throw new Failure(400);
      const user = {
        id: randomUUID(),
        userName: item.userName,
        externalId: item.externalId,
        active: item.active ?? true,
      };
      if (
        this.db
          .prepare('SELECT 1 FROM directory WHERE userName=? OR externalId=?')
          .get(user.userName, user.externalId)
      )
        throw new Failure(409);
      validate([...users, user]);
      this.db
        .prepare('INSERT INTO directory(id,userName,externalId,active) VALUES(?,?,?,?)')
        .run(user.id, user.userName, user.externalId, Number(user.active));
      return { status: 201, body: present(user) };
    }
    if (one && method === 'DELETE') {
      this.db.prepare('UPDATE directory SET active=0,removed=1 WHERE id=?').run(one.id);
      return { status: 204, body: null };
    }
    if (one && (method === 'PATCH' || method === 'PUT')) {
      let enabled: unknown;
      if (method === 'PATCH') {
        const ops = item?.Operations;
        if (
          !Array.isArray(ops) ||
          ops.length !== 1 ||
          typeof ops[0]?.op !== 'string' ||
          ops[0].op.toLowerCase() !== 'replace'
        )
          throw new Failure(400);
        const { path, value } = ops[0];
        if (path === 'active') enabled = value;
        else if (path === undefined && value && typeof value === 'object' && Object.keys(value).length === 1)
          enabled = (value as Command).active;
      } else if (item?.externalId === one.externalId && item?.userName === one.userName)
        enabled = item.active;
      if (typeof enabled !== 'boolean') throw new Failure(400);
      one.active = enabled;
      validate(users);
      this.db.prepare('UPDATE directory SET active=? WHERE id=?').run(Number(enabled), one.id);
      return { status: 200, body: present(one) };
    }
    throw new Failure(405);
  }
}

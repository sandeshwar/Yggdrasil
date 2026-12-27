// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import { accessPolicy, hashed } from '../main/hub/access.js';
import { HubStore } from '../main/hub/store.js';
import { hubServer } from '../main/hub/server.js';
import { Client, connection } from '../main/hub/client.js';

const token = () => randomBytes(32).toString('base64url');
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const op of cleanup.splice(0)) await op();
});
const project = 'payments',
  revision = 'a'.repeat(40);
const begin = { kind: 'begin', project, revision, files: 4, expected: 2, partial: false };
const symbol = { name: 'Account', path: 'lib/account.ts', line: 12 };
const change = {
  path: symbol.path,
  line: 12,
  author: 'writer',
  assignee: 'lead',
  state: 'Requested' as const,
  version: '0'.repeat(64),
  note: 'Check updates',
};
async function fixture() {
  const keys = { ci: token(), lead: token(), writer: token(), guest: token(), other: token() };
  const roles = {
    ci: 'publisher',
    lead: 'reviewer',
    writer: 'contributor',
    guest: 'viewer',
    other: 'reviewer',
  };
  const members = Object.entries(keys).map(([name, secret]) => ({
    name,
    tokenHash: hashed(secret),
    projects: { [name === 'other' ? 'billing' : project]: roles[name as keyof typeof keys] },
  }));
  const server = hubServer(':memory:', () => JSON.stringify({ retentionDays: 30, members }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local server unavailable');
  const endpoint = 'http://127.0.0.1:' + address.port;
  const user = (name: keyof typeof keys) => new Client({ endpoint, token: keys[name], project });
  return {
    members,
    endpoint,
    ci: user('ci'),
    lead: user('lead'),
    writer: user('writer'),
    guest: user('guest'),
    other: user('other'),
  };
}
it('streams an independent CI generation and switches only on complete commit', async () => {
  const { ci, guest, other } = await fixture();
  await expect(guest.send(begin)).rejects.toThrow(/denied/);
  const digest = 'f'.repeat(64);
  const { generation } = (await ci.send({ ...begin, digest })) as { generation: string };
  await expect(ci.send(begin)).rejects.toThrow(/changed/);
  const send = (kind: string, body = {}) => ci.send({ kind, generation, project, ...body });
  await expect(send('append', { offset: 0, definitions: [{ ...symbol, path: '../bad' }] })).rejects.toThrow();
  await send('append', { offset: 0, definitions: [{ ...symbol, path: 'tests/test_account.ts' }, symbol] });
  await expect(send('append', { offset: 0, definitions: [symbol] })).rejects.toThrow(/changed/);
  expect((await guest.search('Acc', '')).hits).toEqual([]);
  await send('commit');
  expect(await ci.send({ ...begin, digest })).toMatchObject({ unchanged: true, symbols: 2 });
  const search = await guest.search('acc', '');
  expect(search.hits[0]).toEqual({ ...symbol, project });
  expect(search.projects[0].revision).toBe(revision);
  expect((await other.search('Account', '')).projects).toEqual([]);
  await expect(other.search('Acc', project)).rejects.toThrow(/denied/);
  const next = (await ci.send({ ...begin, revision: 'b'.repeat(40) })) as { generation: string };
  await expect(ci.send({ kind: 'commit', project, ...next })).rejects.toThrow(/changed/);
  await ci.send({ kind: 'abort', project, ...next });
  expect((await guest.search('acc', '')).hits).toEqual(search.hits);
});
it('isolates project reviews, records actions, rejects stale updates and immediately revokes access', async () => {
  const { members, lead, writer, guest, other, ci } = await fixture();
  await expect(other.board()).rejects.toThrow(/denied/);
  await expect(ci.board()).rejects.toThrow(/denied/);
  const post = { kind: 'publish' as const, workspace: 'a', room: writer.room, previous: 0, change };
  await writer.board(post);
  await expect(writer.board(post)).rejects.toThrow(/changed/);
  const state = await guest.board();
  expect(state.events[0].note).toBe(change.note);
  expect(state.team?.members).toHaveLength(3);
  expect((await guest.board()).events).toEqual(state.events);
  const previous = state.events[0].sequence;
  await expect(guest.board({ ...post, room: guest.room, previous })).rejects.toThrow();
  await expect(
    writer.board({ ...post, previous, change: { ...change, state: 'Reviewed' } }),
  ).rejects.toThrow();
  await lead.board({
    ...post,
    previous,
    room: lead.room,
    change: { ...change, author: 'lead', state: 'Reviewed' },
  });
  const audit = await lead.send({ kind: 'audit', project });
  expect(JSON.stringify(audit)).not.toContain(change.note);
  expect(audit).toMatchObject([
    { actor: 'lead', action: 'Reviewed' },
    { actor: 'writer', action: 'Requested' },
  ]);
  members.splice(
    members.findIndex((m) => m.name === 'writer'),
    1,
  );
  await expect(writer.board()).rejects.toThrow(/denied/);
});
it('enforces current roles, rejects unsafe connection files and disallows browser calls', async () => {
  const { endpoint } = await fixture();
  const dir = mkdtempSync(join(tmpdir(), 'yg-policy-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'access.json');
  const config = { endpoint, token: token(), project };
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  expect(connection(file)).toEqual(config);
  expect(() => connection(file, [dir])).toThrow();
  for (const target of ['http://example.org', 'https://host/path', 'https://name@example.org']) {
    writeFileSync(file, JSON.stringify({ ...config, endpoint: target }));
    expect(() => connection(file)).toThrow();
  }
  if (process.getuid) {
    writeFileSync(file, JSON.stringify(config));
    chmodSync(file, 0o644);
    expect(() => connection(file)).toThrow();
  }
  expect(
    (
      await fetch(endpoint + '/v1', {
        method: 'POST',
        headers: { Origin: 'https://example.org', 'Content-Type': 'application/json' },
      })
    ).status,
  ).toBe(400);
  await expect(new Client(config).board()).rejects.toThrow(/denied/);
});
it('binds access tokens to a configured issuer, subject, token type and audience', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const issuer = 'https://identity.example',
    audience = 'team-service';
  const policy = accessPolicy(
    JSON.stringify({
      retentionDays: 30,
      oidc: { issuer, audience, jwks: { keys: [publicKey.export({ format: 'jwk' })] } },
      members: [{ name: 'reviewer', subject: 'sub1', projects: { billing: 'reviewer' } }],
    }),
  );
  const jwt = (aud: string, typ = 'at+jwt', exp = '10m') =>
    new SignJWT()
      .setProtectedHeader({ alg: 'ES256', typ })
      .setSubject('sub1')
      .setAudience(aud)
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(privateKey);
  expect((await policy.authenticate(await jwt(audience))).role('billing')).toBe('reviewer');
  await expect(policy.authenticate(await jwt('other'))).rejects.toThrow();
  await expect(policy.authenticate(await jwt(audience, 'JWT'))).rejects.toThrow();
  await expect(policy.authenticate(await jwt(audience, 'at+jwt', '-60s'))).rejects.toThrow();
});
it('ages out published records using the configured retention period', async () => {
  const secret = token();
  const auth = accessPolicy(
    JSON.stringify({
      retentionDays: 1,
      members: [{ name: 'ci', tokenHash: hashed(secret), projects: { payments: 'publisher' } }],
    }),
  );
  const store = new HubStore(':memory:');
  cleanup.push(() => store.close());
  const publisher = await auth.authenticate(secret);
  const user = { ...publisher, projects: [project] };
  const read = () => store.run(user, { kind: 'search', term: '', project: '' });
  const lease = store.run(publisher, { ...begin, expected: 0 }) as object;
  store.run(publisher, { kind: 'commit', project, ...lease });
  expect(read()).toMatchObject({ projects: [{ id: project }] });
  vi.useFakeTimers();
  try {
    vi.setSystemTime(Date.now() + 2 * 86400000);
    store.cleanup(1);
  } finally {
    vi.useRealTimers();
  }
  expect(read()).toMatchObject({ projects: [] });
});

it('provisions a restricted user and disables a still-valid identity token through SCIM', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const issuer = 'https://sso.example',
    audience = 'project-service',
    admin = token();
  const policy = JSON.stringify({
    retentionDays: 30,
    oidc: { issuer, audience, jwks: { keys: [publicKey.export({ format: 'jwk' })] } },
    scim: { tokenHash: hashed(admin), projects: { payments: 'contributor' } },
    members: [{ name: 'lead', tokenHash: hashed(token()), projects: { payments: 'reviewer' } }],
  });
  const dir = mkdtempSync(join(tmpdir(), 'directory-'));
  const server = hubServer(join(dir, 'service.sqlite'), () => policy);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  const endpoint = 'http://127.0.0.1:' + address.port;
  const access = await new SignJWT()
    .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
    .setSubject('sub1')
    .setAudience(audience)
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(privateKey);
  const user = new Client({ endpoint, token: access, project });
  const call = (method: string, path: string, body?: object, credential = admin) =>
    fetch(endpoint + '/scim/v2/Users' + path, {
      method,
      headers: { 'Content-Type': 'application/scim+json', Authorization: 'Bearer ' + credential },
      body: body ? JSON.stringify(body) : undefined,
    });
  await expect(user.board()).rejects.toThrow(/denied/);
  expect((await call('GET', '', undefined, access)).status).toBe(401);
  const who = { userName: 'tester', externalId: 'sub1', active: true, role: 'reviewer' };
  const response = await call('POST', '', who);
  expect(response.status).toBe(201);
  const { id } = await response.json();
  expect((await user.board()).team).toMatchObject({ name: 'tester', role: 'contributor' });
  expect((await call('POST', '', who)).status).toBe(409);
  const listed = await call('GET', '?filter=' + encodeURIComponent('userName eq "tester"'));
  expect(await listed.json()).toMatchObject({ totalResults: 1, Resources: [{ id }] });
  expect(
    (await call('PATCH', '/' + id, { Operations: [{ op: 'replace', path: 'active', value: false }] })).status,
  ).toBe(200);
  await expect(user.board()).rejects.toThrow(/denied/);
  expect((await call('PUT', '/' + id, who)).status).toBe(200);
  expect((await user.board()).team?.name).toBe('tester');
  expect((await call('DELETE', '/' + id)).status).toBe(204);
  await expect(user.board()).rejects.toThrow(/denied/);
  expect((await call('POST', '', who)).status).toBe(409);
});

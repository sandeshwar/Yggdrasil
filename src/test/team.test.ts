// @vitest-environment node
import { it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { identity, openTeam, roster, Team } from '../main/team.js';
import { ReviewBoard } from '../main/board.js';
import type { ReviewNote } from '../shared/board.js';
let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'signed-review-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function fixture() {
  const project = randomUUID();
  const profiles = ['reviewer', 'contributor', 'viewer'].map((role) => {
    const folder = join(dir, role);
    mkdirSync(folder);
    return { name: role, role, key: identity(folder).key };
  });
  const policy = join(dir, 'team.json'),
    share = join(dir, 'shared');
  mkdirSync(share);
  writeFileSync(policy, JSON.stringify({ project, members: profiles }));
  const note: ReviewNote = {
    path: 'src/main.ts',
    author: 'contributor',
    assignee: 'reviewer',
    version: 'c'.repeat(64),
    note: 'Can this throw?',
    state: 'Requested',
    line: 12,
  };
  async function client(role: string) {
    const profile = join(dir, role);
    const board = new ReviewBoard();
    const ops = {
      choose: async () => share,
      protectedRoots: () => [profile],
      current: () => {},
      version: async () => note.version,
      team: async () => openTeam(profile, policy),
    };
    const workspace = 'abc';
    const snap = await board.request({ workspace, kind: 'managed' }, ops);
    return {
      snap,
      read: () => board.request({ workspace, kind: 'read' }, ops),
      post: (previous: number, patch: Partial<ReviewNote> = {}) =>
        board.request(
          {
            workspace,
            kind: 'publish',
            room: snap.room!,
            previous,
            change: { ...note, author: role, ...patch },
          },
          ops,
        ),
    };
  }
  return { client, project, policy, profiles, folder: join(share, 'Yggdrasil reviews', project) };
}

it('persists identity, enforces roster permissions and authenticates note locations', async () => {
  const { client, folder, policy } = fixture();
  const viewer = await client('viewer'),
    requester = await client('contributor'),
    reviewer = await client('reviewer');
  await expect(viewer.post(0)).rejects.toThrow(/contributor/);
  await expect(requester.post(0, { author: 'reviewer' })).rejects.toThrow(/profile/);
  await expect(requester.post(0, { assignee: 'viewer' })).rejects.toThrow(/reviewer/);
  await requester.post(0);
  await expect(requester.post(1, { state: 'Reviewed' })).rejects.toThrow(/assigned/);
  await reviewer.post(1, { state: 'Reviewed' });
  expect((await viewer.read()).events).toMatchObject([{ line: 12 }, { state: 'Reviewed' }]);
  expect((await client('reviewer')).snap.events).toHaveLength(2);
  const file = join(folder, 'review-00001.json');
  const original = readFileSync(file, 'utf8');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(original), line: 13 }));
  await expect(client('viewer')).rejects.toThrow(/Cannot read/);
  writeFileSync(file, original);
  writeFileSync(policy, '{}');
  await expect(reviewer.post(2)).rejects.toThrow(/Cannot read/);
});
it('binds events to project and sequence, rejects unknown keys, duplicates and replay', async () => {
  const { client, policy, profiles, project } = fixture();
  const snapshot = await (await client('reviewer')).post(0);
  const event = snapshot.events[0];
  const signer = identity(join(dir, 'reviewer'));
  const team = new Team(roster(readFileSync(policy, 'utf8')), signer);
  expect(team.verify(event, event.proof)).toBe(event.proof);
  expect(() => team.verify(event, event.proof, 'other')).toThrow(/verified/);
  expect(() => team.verify({ ...event, sequence: 2 }, event.proof)).toThrow(/verified/);
  const other = new Team(roster(JSON.stringify({ project: randomUUID(), members: profiles })), signer);
  expect(() => other.verify(event, event.proof)).toThrow(/verified/);
  expect(() => roster(JSON.stringify({ project, members: [...profiles, profiles[0]] }))).toThrow(/roster/);
  expect(() => openTeam(dir, policy)).toThrow(/not an active/);
});

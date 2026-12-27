import { protect, reveal, storePrivate, type ProfileKey } from './protection.js';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import {
  openSync,
  closeSync,
  fsyncSync,
  lstatSync,
  writeFileSync,
  readFileSync,
  constants,
  realpathSync,
} from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { readText, signature } from './core/files.js';
import { boardLimit, type BoardEvent, type BoardMember, type TeamAccess } from '../shared/board.js';

type Member = BoardMember & { key: string; through?: number };
type Roster = { project: string; members: Member[] };
export type SigningIdentity = { key: string; privateKey: KeyObject };
const bad = 'Invalid review roster. Verify member names, roles, project ID and public keys.';
const invalid = 'The signed review could not be verified. Check the roster and journal.';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export function identity(profile: string, key?: ProfileKey): SigningIdentity {
  if (key === 'locked') throw new Error('Unlock the original operating system credential store.');
  const context = 'yggdrasil.review-identity';
  const file = join(profile, 'review-identity.pem');
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    const { privateKey } = generateKeyPairSync('ed25519');
    const fd = openSync(file, 'wx', 0o600);
    try {
      const pem = String(privateKey.export({ format: 'pem', type: 'pkcs8' }));
      writeFileSync(fd, key ? protect(key, context, pem) : pem);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  const stat = lstatSync(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 1024 ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  )
    throw new Error('Review identity is not private.');
  const raw = readFileSync(file, {
    flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    encoding: 'utf8',
  });
  const encrypted = raw.startsWith('yg1.');
  const privateKey = createPrivateKey(encrypted ? reveal(key, context, raw) : raw);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Invalid review identity.');
  if (key && !encrypted) storePrivate(file, protect(key, context, raw));
  return {
    key: createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64'),
    privateKey,
  };
}
export function roster(raw: string): Roster {
  let data: Roster;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(bad);
  }
  if (
    !data ||
    typeof data.project !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(data.project) ||
    !Array.isArray(data.members) ||
    data.members.length < 1 ||
    data.members.length > 128
  )
    throw new Error(bad);
  const names = new Set<string>(),
    keys = new Set<string>();
  for (const m of data.members) {
    if (
      !m ||
      typeof m.name !== 'string' ||
      !/^@?[a-zA-Z0-9][\w.-]{0,63}$/.test(m.name) ||
      names.has(m.name.toLowerCase()) ||
      !['reviewer', 'contributor', 'viewer'].includes(m.role) ||
      typeof m.key !== 'string' ||
      m.key.length !== 60 ||
      keys.has(m.key) ||
      (m.through !== undefined && (!Number.isInteger(m.through) || m.through < 0 || m.through > boardLimit))
    )
      throw new Error(bad);
    try {
      const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(m.key, 'base64') });
      if (
        key.asymmetricKeyType !== 'ed25519' ||
        key.export({ format: 'der', type: 'spki' }).toString('base64') !== m.key
      )
        throw new Error();
    } catch {
      throw new Error(bad);
    }
    names.add(m.name.toLowerCase());
    keys.add(m.key);
  }
  if (!data.members.some((m) => m.role === 'reviewer' && m.through === undefined))
    throw new Error('Include at least one current reviewer.');
  return data;
}

// A local, independently provisioned roster is the trust anchor. Signed
// transcripts cannot be transplanted to a different project or sequence.
export class Team {
  readonly access: TeamAccess;
  private me: Member;
  constructor(
    private data: Roster,
    private signer: SigningIdentity,
    readonly current: () => void = () => {},
  ) {
    const me = data.members.find((m) => m.key === signer.key && m.through === undefined);
    if (!me) throw new Error('This profile is not an active member of the selected roster.');
    this.me = me;
    this.access = {
      project: data.project,
      name: me.name,
      role: me.role,
      members: data.members.filter((m) => m.through === undefined).map(({ name, role }) => ({ name, role })),
    };
  }
  private bytes(event: BoardEvent, previous?: string) {
    const { author, path, version, assignee, note, state, at, sequence, line } = event;
    return Buffer.from(
      JSON.stringify([
        'Yggdrasil reviews v1',
        this.data.project,
        previous ?? '',
        sequence,
        at,
        author,
        path,
        version,
        assignee,
        note,
        state,
        line ?? null,
      ]),
    );
  }
  private check(event: BoardEvent, posting = false) {
    const member = this.data.members.find((m) => m.name === event.author);
    const assigned = this.data.members.find((m) => m.name === event.assignee);
    if (!member || member.role === 'viewer' || event.sequence > (member.through ?? boardLimit))
      throw new Error('A current contributor or reviewer must post this update.');
    if (
      !assigned ||
      assigned.role !== 'reviewer' ||
      (posting && assigned.through !== undefined) ||
      event.sequence > (assigned.through ?? boardLimit)
    )
      throw new Error('Assign the review to a reviewer on this roster.');
    if (event.state === 'Reviewed' && (member !== assigned || member.role !== 'reviewer'))
      throw new Error('Only the assigned reviewer can mark this file reviewed.');
    return member;
  }
  seal(event: BoardEvent, previous?: string) {
    this.current();
    if (event.author !== this.me.name) throw new Error('The author must match this profile.');
    this.check(event, true);
    return sign(null, this.bytes(event, previous), this.signer.privateKey).toString('base64');
  }
  verify(event: BoardEvent, proof: unknown, previous?: string) {
    const signer = this.check(event);
    if (typeof proof !== 'string' || proof.length !== 88) throw new Error(invalid);
    const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(signer.key, 'base64') });
    const sig = Buffer.from(proof, 'base64');
    if (sig.toString('base64') !== proof || !verify(null, this.bytes(event, previous), key, sig))
      throw new Error(invalid);
    return proof;
  }
}

export function openTeam(profile: string, policy: string, key?: ProfileKey) {
  const file = realpathSync.native(policy);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536 || stat.nlink !== 1) throw new Error(bad);
  const text = readText(dirname(file), basename(file), signature(stat));
  const fingerprint = hash(text);
  return new Team(roster(text), identity(profile, key), () => {
    if (hash(readText(dirname(file), basename(file), signature(stat))) !== fingerprint)
      throw new Error('Review roster changed. Reconnect before continuing.');
  });
}

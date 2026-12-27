import type { DirectoryUser } from './directory.js';
import { createHash } from 'node:crypto';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { hubName } from '../../shared/hub.js';
import { catalogId } from '../../shared/catalog.js';
import type { BoardMember } from '../../shared/board.js';

export class Failure extends Error {
  constructor(readonly status: number) {
    super('Team service request declined.');
  }
}
type Role = BoardMember['role'] | 'publisher';
type Member = { name: string; tokenHash?: string; subject?: string; projects: Record<string, Role> };
type Policy = {
  members: Member[];
  retentionDays: number;
  scim?: { tokenHash: string; projects: Record<string, Role> };
  oidc?: { issuer: string; audience: string; jwks: JSONWebKeySet };
};
const invalid = () => {
  throw new Error('Check the team access file.');
};
export const hashed = (token: string) => createHash('sha256').update(token).digest('hex');

export function accessPolicy(raw: string, directory: DirectoryUser[] = []) {
  const input: Policy = JSON.parse(raw);
  if (
    !input ||
    !Number.isSafeInteger(input.retentionDays) ||
    input.retentionDays < 1 ||
    input.retentionDays > 3650 ||
    !Array.isArray(input.members) ||
    input.members.length < 1 ||
    input.members.length > 500
  )
    invalid();
  const names = new Set<string>(),
    credentials = new Map<string, Member>();
  const provider = input.oidc;
  if (
    provider &&
    (typeof provider.issuer !== 'string' ||
      !provider.issuer.startsWith('https://') ||
      !provider.audience ||
      typeof provider.audience !== 'string' ||
      !Array.isArray(provider.jwks?.keys) ||
      !provider.jwks.keys.length ||
      provider.jwks.keys.some((k) => !['EC', 'RSA'].includes(k.kty ?? '') || 'd' in k))
  )
    invalid();
  const provisioning = input.scim;
  if (provisioning) {
    if (
      !provider ||
      typeof provisioning.tokenHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(provisioning.tokenHash) ||
      !provisioning.projects ||
      typeof provisioning.projects !== 'object' ||
      Array.isArray(provisioning.projects) ||
      Object.entries(provisioning.projects).some(
        ([project, role]) => !catalogId(project) || !['contributor', 'viewer'].includes(role),
      ) ||
      input.members.some(
        (m) =>
          m.tokenHash === provisioning.tokenHash ||
          directory.some(
            (d) => d.externalId === m.subject || d.userName.toLowerCase() === m.name.toLowerCase(),
          ),
      )
    )
      invalid();
    for (const d of directory)
      if (d.active)
        input.members.push({ name: d.userName, subject: d.externalId, projects: provisioning.projects });
    if (input.members.length > 500 || directory.length > 500) invalid();
  }
  const keys = provider && createLocalJWKSet(provider.jwks);
  for (const m of input.members) {
    if (
      !m ||
      !hubName(m.name) ||
      names.has(m.name.toLowerCase()) ||
      !m.projects ||
      typeof m.projects !== 'object' ||
      Array.isArray(m.projects) ||
      Object.keys(m.projects).length > 500 ||
      Object.entries(m.projects).some(
        ([repo, role]) =>
          !catalogId(repo) || !['viewer', 'contributor', 'reviewer', 'publisher'].includes(role),
      )
    )
      invalid();
    names.add(m.name.toLowerCase());
    if ((m.tokenHash !== undefined) === (m.subject !== undefined)) invalid();
    if (
      m.subject !== undefined
        ? !provider || typeof m.subject !== 'string' || !m.subject || m.subject.length > 512
        : typeof m.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(m.tokenHash)
    )
      invalid();
    const id = m.subject ? 'sub:' + m.subject : 'hash:' + m.tokenHash;
    if (credentials.has(id)) invalid();
    credentials.set(id, m);
  }
  return {
    retentionDays: input.retentionDays,
    canProvision: (token: string) => !!provisioning && hashed(token) === provisioning.tokenHash,
    async authenticate(token: string) {
      let me = credentials.get('hash:' + hashed(token));
      if (!me && provider && keys) {
        try {
          const { payload } = await jwtVerify(token, keys, {
            algorithms: ['RS256', 'ES256'],
            issuer: provider.issuer,
            audience: provider.audience,
            typ: 'at+jwt',
            requiredClaims: ['exp', 'sub', 'iat'],
            maxTokenAge: '1h',
          });
          if (typeof payload.sub === 'string') me = credentials.get('sub:' + payload.sub);
        } catch {
          throw new Failure(401);
        }
      }
      if (!me) throw new Failure(401);
      const member = me;
      return {
        name: member.name,
        role: (repo: string) =>
          Object.prototype.hasOwnProperty.call(member.projects, repo) ? member.projects[repo] : undefined,
        projects: Object.keys(member.projects).filter((k) => member.projects[k] !== 'publisher'),
        members: (repo: string): BoardMember[] =>
          input.members.flatMap((m) => {
            const role = m.projects[repo];
            return Object.prototype.hasOwnProperty.call(m.projects, repo) && role !== 'publisher'
              ? [{ name: m.name, role }]
              : [];
          }),
      };
    },
  };
}
export type Principal = Awaited<ReturnType<ReturnType<typeof accessPolicy>['authenticate']>>;

import { randomUUID } from 'node:crypto';
import {
  decisionLimit,
  type AgentPlan,
  type PlanAccess,
  type PlanSnapshot,
  type SharedDecision,
} from '../shared/live.js';
import type { Detail } from '../shared/platform.js';
import type { MemoryEntry } from '../shared/recall.js';
import {
  eligiblePath,
  safeText,
  resolveDecisions,
  validSelections,
  type Approval,
  type CoordinationReads,
} from './agentDecisions.js';
import type { Session } from './session.js';

export type FeedSession = Pick<Session, 'project' | 'indexRevision' | 'query' | 'checkGeneration' | 'status'>;
export type Access = { plans?: PlanAccess; approvals: Approval[] };
type RecordPlan = {
  plan: AgentPlan;
  until: number;
  timer: NodeJS.Timeout;
  links: Map<string, PlanSnapshot['dependencies']>;
  partial: boolean;
};
const ttl = 5 * 60 * 1000;
const maxLinks = 32;

// Count distinct conflicts, even when both plans report the same import.
function addLink(links: PlanSnapshot['dependencies'], from: string, to: string, limit = maxLinks) {
  if (from === to || links.some((link) => link.from === from && link.to === to)) return true;
  if (links.length >= limit) return false;
  links.push({ from, to });
  return true;
}

class Denied extends Error {
  constructor(readonly status: number) {
    super('Coordination request refused.');
  }
}
const requireValid = (ok: unknown, status = 400) => {
  if (!ok) throw new Denied(status);
};
const identifier = (value: unknown) => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

// Created for one local feed and one primary session. HTTP handlers cannot
// switch the repository or reach any other desktop services.
export class Coordinator {
  private plans = new Map<string, RecordPlan>();
  private busy = false;
  private revision = -1;
  private base = '';

  constructor(
    private session: FeedSession,
    private active: () => FeedSession | undefined,
    private changed: () => void,
    private clock: () => number = () => performance.now(),
  ) {}

  close() {
    for (const entry of this.plans.values()) clearTimeout(entry.timer);
    this.plans.clear();
  }
  drop(actor: string) {
    const previous = this.plans.get(actor);
    if (!previous) return;
    clearTimeout(previous.timer);
    this.plans.delete(actor);
    this.changed();
  }
  private expire() {
    const now = Date.now(),
      elapsed = this.clock();
    for (const [actor, { plan, until }] of this.plans)
      if (now >= plan.expires || elapsed >= until) this.drop(actor);
  }
  private baseRevision() {
    if (this.revision !== this.session.indexRevision || !this.base) {
      this.revision = this.session.indexRevision;
      this.base = randomUUID();
    }
    return this.base;
  }

  snapshot(): PlanSnapshot {
    this.expire();
    const baseRevision = this.baseRevision();
    const { limited, enabled, updating, error } = this.session.status();
    let partial = limited || !enabled || !!updating || !!error;
    const writers = new Map<string, string[]>();
    const plans = [];
    for (const { plan, partial: incomplete } of this.plans.values()) {
      plans.push(plan);
      if (incomplete || plan.baseRevision !== baseRevision) partial = true;
      for (const path of plan.paths) {
        const names = writers.get(path) ?? [];
        names.push(plan.actor);
        writers.set(path, names);
      }
    }
    const overlaps = [...writers]
      .filter(([, actors]) => actors.length > 1)
      .map(([path, actors]) => ({ path, actors }));
    const dependencies: PlanSnapshot['dependencies'] = [];
    const active = new Set(plans.map((p) => p.id));
    for (const { plan, links } of this.plans.values()) {
      if (plan.baseRevision !== baseRevision) continue;
      for (const [peer, pairs] of links) {
        if (!active.has(peer)) continue;
        for (const { from, to } of pairs) {
          if (!addLink(dependencies, from, to)) {
            partial = true;
            break;
          }
        }
      }
    }
    return { baseRevision, plans, overlaps, dependencies, partial };
  }

  // Serialize validation and replacement. Pin both the session and the
  // specific grant through every wait, including the final generation check.
  private async run<T>(
    authorized: () => boolean,
    prepare: (read: CoordinationReads, base: string) => Promise<() => T>,
  ) {
    requireValid(!this.busy, 429);
    this.busy = true;
    try {
      const session = this.session;
      const revision = session.indexRevision;
      const deadline = performance.now() + 4000;
      const check = () => {
        requireValid(authorized(), 401);
        const status = session.status();
        requireValid(
          this.active() === session &&
            session.indexRevision === revision &&
            !status.updating &&
            !status.error &&
            performance.now() < deadline,
          409,
        );
      };
      const read: CoordinationReads = {
        memory: () => {
          check();
          return session.query({ type: 'recall', action: 'list', workspace: session.project.id }) as Promise<
            MemoryEntry[]
          >;
        },
        version: (path) => {
          check();
          return session.query({ type: 'fileVersion', path }) as Promise<string>;
        },
        detail: (path) => {
          check();
          return session.query({ type: 'detail', path }) as Promise<Detail>;
        },
      };
      check();
      this.expire();
      const commit = await prepare(read, this.baseRevision());
      check();
      await session.checkGeneration();
      check();
      this.expire();
      return commit();
    } finally {
      this.busy = false;
    }
  }

  async approve(
    plans: PlanAccess | undefined,
    selections: SharedDecision[] | undefined,
    authorized: () => boolean,
  ) {
    try {
      requireValid(plans === undefined || plans === 'view' || plans === 'submit');
      requireValid(selections === undefined || validSelections(selections));
      return await this.run(authorized, async (read) => {
        const approvals = await resolveDecisions(read, selections ?? []);
        requireValid(approvals.length === (selections?.length ?? 0));
        return () => ({ plans, approvals });
      });
    } catch {
      throw new Error('Check permissions and current references. Review the selected decisions and retry.');
    }
  }

  async receive(
    actor: string,
    access: Access,
    payload: Record<string, unknown>,
    authorized: () => boolean,
    reply: (status: number, data?: unknown) => void,
  ) {
    try {
      const { action, id, intent, paths, ids, baseRevision } = payload;
      const fields = (...allowed: string[]) =>
        requireValid(Object.keys(payload).every((k) => k === 'action' || allowed.includes(k)));
      if (action === 'decisions') {
        fields('ids');
        requireValid(access.approvals.length, 403);
        requireValid(
          ids === undefined ||
            (Array.isArray(ids) && ids.length > 0 && ids.length <= decisionLimit && ids.every(identifier)),
        );
        const selected = access.approvals.filter((a) => !Array.isArray(ids) || ids.includes(a.decision.id));
        await this.run(authorized, async (read) => {
          const current = await resolveDecisions(
            read,
            selected.map((a) => a.decision),
          );
          const decisions = current
            .filter((a) => selected.some((grant) => a.fingerprint === grant.fingerprint))
            .map((a) => a.decision);
          return () => reply(200, { decisions });
        });
        return;
      }
      requireValid(access.plans, 403);
      if (action === 'plans') {
        fields();
        await this.run(authorized, async () => () => reply(200, this.snapshot()));
        return;
      }
      requireValid(access.plans === 'submit', 403);
      if (action === 'disconnect') {
        fields('id');
        requireValid(identifier(id));
        this.expire();
        requireValid(this.plans.get(actor)?.plan.id === id, 409);
        this.drop(actor);
        reply(200, { disconnected: true });
        return;
      }
      if (action === 'submit') {
        fields('baseRevision', 'intent', 'paths', 'id');
        requireValid(
          safeText(intent, 256) &&
            Array.isArray(paths) &&
            paths.length > 0 &&
            paths.length <= 64 &&
            paths.every(eligiblePath) &&
            new Set(paths).size === paths.length &&
            Buffer.byteLength(JSON.stringify({ intent, paths })) <= 4096 &&
            (id === undefined || identifier(id)),
        );
      } else {
        requireValid(action === 'renew' && identifier(id));
        fields('baseRevision', 'id');
      }
      requireValid(identifier(baseRevision));
      await this.run(authorized, async (read, base) => {
        const previous = this.plans.get(actor)?.plan;
        requireValid(base === baseRevision && previous?.id === id, 409);
        if (action === 'renew') requireValid(previous?.baseRevision === base, 409);
        const draft = action === 'renew' ? previous! : { intent: intent as string, paths: paths as string[] };
        // Keep only edges between declared paths. Never return other imports,
        // symbol labels, source, file hashes or private index metadata.
        // Keep at most 32 links plus one overflow witness per pair of plans.
        // A departing writer must free up space for the remaining writers.
        const links: RecordPlan['links'] = new Map();
        const writers = new Map<string, PlanSnapshot['dependencies'][]>();
        for (const { plan } of this.plans.values()) {
          if (plan.actor === actor) continue;
          const pairs: PlanSnapshot['dependencies'] = [];
          links.set(plan.id, pairs);
          for (const path of plan.paths) {
            const owners = writers.get(path) ?? [];
            owners.push(pairs);
            writers.set(path, owners);
          }
        }
        let partial = false;
        const link = (peerPath: string, from: string, to: string) => {
          for (const pairs of writers.get(peerPath) ?? []) {
            if (pairs.length <= maxLinks) addLink(pairs, from, to, maxLinks + 1);
          }
        };
        for (const path of draft.paths) {
          const detail = await read.detail(path);
          requireValid(detail.path === path);
          await read.version(path);
          partial ||= !!detail.truncated;
          for (const { target } of detail.imports) if (target) link(target, path, target);
          for (const row of detail.dependents) link(row.path, row.path, path);
        }
        return () => {
          requireValid(this.plans.get(actor)?.plan === previous, 409);
          this.drop(actor);
          const plan = {
            actor,
            id: randomUUID(),
            baseRevision: base,
            paths: draft.paths,
            intent: draft.intent,
            expires: Date.now() + ttl,
          };
          const timer = setTimeout(() => {
            if (this.plans.get(actor)?.plan === plan) this.drop(actor);
          }, ttl);
          this.plans.set(actor, { plan, links, partial, timer, until: this.clock() + ttl });
          this.changed();
          reply(200, this.snapshot());
        };
      });
    } catch (e) {
      reply(e instanceof Denied ? e.status : 409);
    }
  }
}

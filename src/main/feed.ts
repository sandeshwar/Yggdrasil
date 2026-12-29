import type { Server, IncomingMessage, ServerResponse } from 'node:http';
import { LoopbackListener, RateWindow } from './loopback.js';
import { randomBytes } from 'node:crypto';
import { parseActivity, type LogEvent } from '../shared/activity.js';
import type { FeedRequest, FeedSnapshot } from '../shared/live.js';
import { Coordinator, type Access, type FeedSession } from './coordination.js';
type Agent = {
  actor: string;
  token?: string;
  last?: number;
  count: number;
  rate: RateWindow;
  access?: Access;
};
const lifetime = 4 * 60 * 60 * 1000;
const maxSize = 8192;
const maxEvents = 1000;
const maxMemory = 1024 * 1024;
const route = '/v1/events';
const coordinationRoute = '/v1/coordinate';

export class FeedBuffer {
  private events: { event: LogEvent; size: number }[] = [];
  private bytes = 0;
  private total = 0;

  get lastTime() {
    return this.events[this.events.length - 1]?.event.time ?? 0;
  }

  append(event: LogEvent) {
    const size = Buffer.byteLength(JSON.stringify(event)) + 16;
    this.events.push({ event, size });
    this.bytes += size;
    this.total++;
    while (this.events.length > maxEvents || this.bytes > maxMemory) this.bytes -= this.events.shift()!.size;
  }

  snapshot(statusOnly = false) {
    return {
      events: statusOnly ? [] : this.events.map((e) => e.event),
      total: this.total,
      dropped: this.total - this.events.length,
    };
  }
}

export class AgentFeed {
  private workspace = '';
  private listener = new LoopbackListener({
    name: 'feed',
    connections: 24,
    lifetime,
    receive: (server, req, res) => this.receive(server, req, res),
    expired: () => {
      this.stop();
      this.emit();
    },
  });
  private agents = new Map<string, Agent>();
  private coordinator?: Coordinator;
  private policy = 0;
  private notify?: NodeJS.Timeout;
  private buffer = new FeedBuffer();
  constructor(
    private changed: (workspace: string) => void,
    private clock?: () => number,
    private current?: () => FeedSession | undefined,
  ) {}
  private emit() {
    if (!this.notify)
      this.notify = setTimeout(() => {
        this.notify = undefined;
        this.changed(this.workspace);
      }, 200);
  }
  private stop() {
    this.listener.stop();
    this.coordinator?.close();
    this.coordinator = undefined;
    for (const agent of this.agents.values()) {
      agent.token = undefined;
      agent.access = undefined;
    }
  }
  indexChanged() {
    if (this.coordinator) this.emit();
  }
  forget(id: string, actor?: string) {
    this.policy++;
    for (const agent of this.agents.values()) {
      if (!agent.access || (actor !== undefined && agent.actor !== actor)) continue;
      const approvals = agent.access.approvals.filter((a) => a.decision.id !== id);
      if (approvals.length !== agent.access.approvals.length) {
        agent.access = { ...agent.access, approvals };
        this.emit();
      }
    }
  }
  close() {
    this.stop();
    clearTimeout(this.notify);
    this.notify = undefined;
    this.workspace = '';
    this.agents.clear();
    this.buffer = new FeedBuffer();
  }
  private receive(server: Server, req: IncomingMessage, res: ServerResponse) {
    const finish = (status: number, result?: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      let body = result === undefined ? undefined : JSON.stringify(result);
      if (body !== undefined && Buffer.byteLength(body) > 512 * 1024) {
        status = 500;
        body = undefined;
      }
      if (body !== undefined) res.setHeader('Content-Type', 'application/json');
      res.writeHead(status, { 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(body);
    };
    if (
      !this.listener.host ||
      req.headers.host !== this.listener.host ||
      req.headers.origin !== undefined ||
      req.headers['sec-fetch-site'] !== undefined ||
      req.method !== 'POST' ||
      (req.url !== route && req.url !== coordinationRoute)
    )
      return finish(403);
    const authorization = req.headers.authorization;
    const agent =
      authorization &&
      [...this.agents.values()].find((a) => a.token && authorization === 'Bearer ' + a.token);
    if (!agent || !this.listener.current(server)) return finish(401);
    if (req.headers['content-type'] !== 'application/json' || req.headers['content-encoding'])
      return finish(415);
    const length = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(length) || length < 1 || length > maxSize) return finish(413);
    if (agent.rate.request() > 30) return finish(429);
    const chunks: Buffer[] = [];
    req.on('error', () => finish(400));
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (!this.listener.current(server) || !agent.token || authorization !== 'Bearer ' + agent.token)
        return finish(401);
      try {
        const payload = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return finish(400);
        if (req.url === coordinationRoute) {
          const { access } = agent;
          if (!access || !this.coordinator) return finish(403);
          void this.coordinator.receive(
            agent.actor,
            access,
            payload,
            () =>
              this.listener.current(server) &&
              agent.access === access &&
              !!agent.token &&
              !res.destroyed &&
              !res.writableEnded,
            finish,
          );
          return;
        }
        if (
          Object.keys(payload).some((key) => !['action', 'outcome', 'path', 'line', 'summary'].includes(key))
        )
          return finish(400);
        // Agent identity and timestamps always come from the listener.
        const time = Math.max(Date.now(), this.buffer.lastTime);
        const {
          events: [event],
        } = parseActivity(
          JSON.stringify({
            version: 1,
            title: 'Live',
            events: [{ ...payload, actor: agent.actor, at: new Date(time).toISOString() }],
          }),
        );
        this.buffer.append(event);
        agent.count++;
        agent.last = time;
        this.emit();
        finish(204);
      } catch {
        finish(400);
      }
    });
  }
  async request(req: FeedRequest): Promise<FeedSnapshot> {
    if (
      !req ||
      typeof req.workspace !== 'string' ||
      !req.workspace ||
      (this.workspace && req.workspace !== this.workspace)
    )
      throw new Error('Workspace changed.');
    this.workspace = req.workspace;
    this.listener.checkExpiry();
    let credential: FeedSnapshot['credential'];
    switch (req.kind) {
      case 'start': {
        await this.listener.start();
        const session = this.current?.();
        if (session && this.current && session.project.id === this.workspace && this.workspace !== 'demo')
          this.coordinator = new Coordinator(session, this.current, () => this.emit(), this.clock);
        break;
      }
      case 'issue': {
        const actor = req.actor;
        if (!this.listener.host) throw new Error('Start a live feed first.');
        if (
          typeof actor !== 'string' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,47}$/.test(actor) ||
          actor !== actor.trim() ||
          /^(auri|reviewer)$/i.test(actor)
        )
          throw new Error(
            'Use a unique agent name up to 48 letters, digits, spaces, periods, underscores or hyphens.',
          );
        if (
          this.agents.size >= 32 ||
          [...this.agents.keys()].some((label) => label.toLowerCase() === actor.toLowerCase())
        )
          throw new Error('Choose a new agent name. Up to 32 names per recording.');
        let access: Access | undefined;
        if (req.plans !== undefined || req.decisions !== undefined) {
          const owner = this.coordinator,
            policy = this.policy;
          if (!owner) throw new Error('Start a local workspace feed first.');
          const valid = () => {
            this.listener.checkExpiry();
            return (
              owner === this.coordinator &&
              policy === this.policy &&
              this.agents.size < 32 &&
              ![...this.agents.keys()].some((label) => label.toLowerCase() === actor.toLowerCase())
            );
          };
          access = await owner.approve(req.plans, req.decisions, valid);
          if (!valid()) throw new Error('Feed changed. Review permissions and retry.');
        }
        credential = { actor, token: randomBytes(32).toString('hex') };
        this.agents.set(actor, { ...credential, count: 0, rate: new RateWindow(this.clock), access });
        break;
      }
      case 'unshare':
        if (typeof req.id !== 'string' || !this.agents.has(req.actor))
          throw new Error('Unknown decision grant.');
        this.forget(req.id, req.actor);
        break;
      case 'revoke': {
        const agent = this.agents.get(req.actor);
        if (!agent) throw new Error('Unknown agent.');
        agent.token = undefined;
        agent.access = undefined;
        this.coordinator?.drop(agent.actor);
        break;
      }
      case 'stop':
        this.stop();
        break;
      case 'clear':
        this.close();
        this.workspace = req.workspace;
        break;
      case 'snapshot':
      case 'status':
        break;
      default:
        throw new Error('Unknown agent operation.');
    }
    if (req.kind !== 'snapshot' && req.kind !== 'status') this.emit();
    return {
      endpoint: this.listener.host ? 'http://' + this.listener.host + route : undefined,
      expires: this.listener.expires,
      agents: [...this.agents.values()].map(({ actor, count, last, token, access }) => ({
        actor,
        count,
        last,
        enabled: !!token,
        ...(access &&
          req.kind !== 'status' && {
            plans: access.plans,
            decisions: access.approvals.map(({ decision: { id, summary } }) => ({ id, summary })),
          }),
      })),
      ...(this.coordinator && req.kind !== 'status' && { coordination: this.coordinator.snapshot() }),
      ...this.buffer.snapshot(req.kind === 'status'),
      ...(credential && { credential }),
    };
  }
}

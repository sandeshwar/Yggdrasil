import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { parseActivity, type LogEvent } from '../shared/activity.js';
import type { FeedRequest, FeedSnapshot } from '../shared/live.js';
type Agent = { actor: string; token?: string; last?: number; count: number; window: number; sent: number };
const lifetime = 4 * 60 * 60 * 1000;
const maxSize = 8192;
const maxEvents = 1000;
const maxMemory = 1024 * 1024;
const route = '/v1/events';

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
  private server?: Server;
  private host = '';
  private expires?: number;
  private agents = new Map<string, Agent>();
  private timer?: NodeJS.Timeout;
  private notify?: NodeJS.Timeout;
  private buffer = new FeedBuffer();
  constructor(private changed: (workspace: string) => void) {}
  private emit() {
    if (!this.notify)
      this.notify = setTimeout(() => {
        this.notify = undefined;
        this.changed(this.workspace);
      }, 200);
  }
  private stop() {
    clearTimeout(this.timer);
    this.host = '';
    this.expires = undefined;
    for (const agent of this.agents.values()) agent.token = undefined;
    const server = this.server;
    this.server = undefined;
    server?.close();
    server?.closeAllConnections();
  }
  close() {
    this.stop();
    clearTimeout(this.notify);
    this.notify = undefined;
    this.workspace = '';
    this.agents.clear();
    this.buffer = new FeedBuffer();
  }
  private async start() {
    if (this.server) throw new Error('The feed is already running.');
    const server = createServer(
      {
        headersTimeout: 5000,
        requestTimeout: 5000,
        keepAliveTimeout: 1000,
        maxHeaderSize: 4096,
        connectionsCheckingInterval: 1000,
      },
      (req, res) => this.receive(server, req, res),
    );
    this.server = server;
    server.maxConnections = 24;
    server.maxRequestsPerSocket = 1;
    server.setTimeout(5000, (socket) => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('close', () => reject(new Error('Feed closed.')));
        server.on('error', (error) => {
          if (server === this.server) {
            this.stop();
            this.emit();
          }
          reject(error);
        });
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === 'string' || server !== this.server) throw new Error('Feed closed.');
      this.host = '127.0.0.1:' + address.port;
      this.expires = Date.now() + lifetime;
      this.timer = setTimeout(() => {
        this.stop();
        this.emit();
      }, lifetime);
    } catch {
      if (server === this.server) this.stop();
      server.close();
      throw new Error('Unable to open the local agent feed.');
    }
  }
  private receive(server: Server, req: IncomingMessage, res: ServerResponse) {
    const finish = (status: number) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, { 'Cache-Control': 'no-store', Connection: 'close' });
      res.end();
    };
    if (
      server !== this.server ||
      !this.host ||
      req.headers.host !== this.host ||
      req.headers.origin !== undefined ||
      req.headers['sec-fetch-site'] !== undefined ||
      req.method !== 'POST' ||
      req.url !== route
    )
      return finish(403);
    const authorization = req.headers.authorization;
    const agent =
      authorization &&
      [...this.agents.values()].find((a) => a.token && authorization === 'Bearer ' + a.token);
    if (!agent || Date.now() >= (this.expires ?? 0)) return finish(401);
    if (req.headers['content-type'] !== 'application/json' || req.headers['content-encoding'])
      return finish(415);
    const length = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(length) || length < 1 || length > maxSize) return finish(413);
    const now = Date.now();
    if (now - agent.window >= 1000) {
      agent.window = now;
      agent.sent = 0;
    }
    if (++agent.sent > 30) return finish(429);
    const chunks: Buffer[] = [];
    req.on('error', () => finish(400));
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (
        this.server !== server ||
        !agent.token ||
        authorization !== 'Bearer ' + agent.token ||
        Date.now() >= (this.expires ?? 0)
      )
        return finish(401);
      try {
        const payload = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)));
        if (
          !payload ||
          typeof payload !== 'object' ||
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
    // Wall time can advance past the deadline before the timer runs (e.g. sleep).
    if (this.expires !== undefined && Date.now() >= this.expires) {
      this.stop();
      this.emit();
    }
    let credential: FeedSnapshot['credential'];
    switch (req.kind) {
      case 'start':
        await this.start();
        break;
      case 'issue': {
        const actor = req.actor;
        if (!this.host) throw new Error('Start a live feed first.');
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
        credential = { actor, token: randomBytes(32).toString('hex') };
        this.agents.set(actor, { ...credential, count: 0, window: 0, sent: 0 });
        break;
      }
      case 'revoke': {
        const agent = this.agents.get(req.actor);
        if (!agent) throw new Error('Unknown agent.');
        agent.token = undefined;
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
      endpoint: this.host ? 'http://' + this.host + route : undefined,
      expires: this.expires,
      agents: [...this.agents.values()].map(({ actor, count, last, token }) => ({
        actor,
        count,
        last,
        enabled: !!token,
      })),
      ...this.buffer.snapshot(req.kind === 'status'),
      ...(credential && { credential }),
    };
  }
}

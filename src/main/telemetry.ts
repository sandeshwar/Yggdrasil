import type { Server, IncomingMessage, ServerResponse } from 'node:http';
import { LoopbackListener, RateWindow } from './loopback.js';
import { createHash, randomBytes } from 'node:crypto';
import { parseOTLP } from '../shared/otlp.js';
import type { TraceRequest, TraceSnapshot } from '../shared/telemetry.js';
import { TraceBuffer } from './traceBuffer.js';

const lifetime = 60 * 60 * 1000;
const route = '/v1/traces';
const maxBytes = 512 * 1024;
const newToken = () => randomBytes(32).toString('hex');
const nameKey = (name: string) => createHash('sha256').update(name, 'utf16le').digest('base64');

// A single, explicitly started desktop session. Only projected spans survive
// the request. Headers, raw exports, and credentials never enter event logs.
export class TraceReceiver {
  private workspace = '';
  private listener = new LoopbackListener({
    name: 'local trace receiver',
    connections: 12,
    lifetime,
    receive: (server, req, res) => this.receive(server, req, res),
    expired: () => {
      this.stop();
      this.emit();
    },
  });
  private token?: string;
  private notify?: NodeJS.Timeout;
  private rejected = 0;
  private buffer = new TraceBuffer();
  private rate = new RateWindow();

  constructor(
    private changed: (workspace: string) => void,
    private clock?: () => number,
  ) {}

  private emit() {
    this.notify ??= setTimeout(() => {
      this.notify = undefined;
      this.changed(this.workspace);
    }, 250);
  }

  private stop() {
    this.listener.stop();
    this.token = undefined;
  }
  close() {
    this.stop();
    clearTimeout(this.notify);
    this.notify = undefined;
    this.workspace = '';
    this.rejected = 0;
    this.buffer = new TraceBuffer();
  }
  private receive(server: Server, req: IncomingMessage, res: ServerResponse) {
    const { headers } = req;
    const auth = headers.authorization;
    const allowed = () => this.listener.current(server) && !!this.token && auth === 'Bearer ' + this.token;
    const finish = (code: number) => {
      if (res.writableEnded || res.destroyed) return;
      if (code >= 400 && allowed()) {
        this.rejected++;
        this.emit();
      }
      res.writeHead(code, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        Connection: 'close',
        ...(code === 429 ? { 'Retry-After': '1' } : {}),
      });
      res.end('{}');
    };
    req.on('error', () => finish(400));
    if (
      !this.listener.host ||
      headers.host !== this.listener.host ||
      req.headersDistinct.host?.length !== 1 ||
      headers.origin !== undefined ||
      headers['sec-fetch-site'] !== undefined ||
      req.method !== 'POST' ||
      req.url !== route
    )
      return finish(403);
    if (!allowed() || req.headersDistinct.authorization?.length !== 1) return finish(401);
    if (
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type'] ?? '') ||
      req.headersDistinct['content-type']?.length !== 1 ||
      headers['content-encoding'] !== undefined ||
      (headers['transfer-encoding'] !== undefined && headers['transfer-encoding'].toLowerCase() !== 'chunked')
    )
      return finish(415);
    const length = Number(headers['content-length'] ?? maxBytes);
    if (!Number.isSafeInteger(length) || length < 1 || length > maxBytes) return finish(413);
    if (this.rate.request() > 12) return finish(429);
    // A stream can arrive in many tiny chunks. Bound retained memory by
    // payload size rather than keeping a separate Buffer object per chunk.
    const body = Buffer.alloc(length);
    let received = 0;
    req.on('data', (chunk: Buffer) => {
      if (res.writableEnded || res.destroyed) return;
      if (!allowed()) return finish(401);
      const bytes = this.rate.addBytes(chunk.length);
      if (received + chunk.length > body.length) return finish(413);
      if (bytes > 2 * 1024 * 1024) return finish(429);
      received += chunk.copy(body, received);
    });
    req.on('end', () => {
      if (res.writableEnded || res.destroyed) return;
      // A token rotation or workspace switch may have intervened mid-body.
      if (!allowed()) return finish(401);
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, received));
        this.buffer.append(parseOTLP(text, true, nameKey));
        this.emit();
        finish(200);
      } catch {
        finish(400);
      }
    });
  }

  async request(req: TraceRequest): Promise<TraceSnapshot> {
    if (
      !req ||
      typeof req.workspace !== 'string' ||
      !req.workspace ||
      req.workspace === 'demo' ||
      (this.workspace && this.workspace !== req.workspace)
    )
      throw new Error('Open the original local workspace.');
    this.workspace = req.workspace;
    this.listener.checkExpiry();
    const snapshot = (): TraceSnapshot => ({
      endpoint: this.listener.host ? 'http://' + this.listener.host + route : undefined,
      expires: this.listener.expires,
      rejected: this.rejected,
      ...this.buffer.counts(),
    });
    switch (req.kind) {
      case 'start':
        await this.listener.start();
        if (this.workspace !== req.workspace || !this.listener.host)
          throw new Error('Trace receiver closed.');
        this.rate = new RateWindow(this.clock);
        this.token = newToken();
        break;
      case 'rotate':
        if (!this.listener.host) throw new Error('Start the trace receiver first.');
        this.token = newToken();
        break;
      case 'stop':
        this.stop();
        break;
      case 'clear':
        this.close();
        this.workspace = req.workspace;
        break;
      case 'status':
        return snapshot();
      case 'list':
        return { ...snapshot(), recent: this.buffer.list() };
      case 'capture':
        if (req.trace !== undefined && (typeof req.trace !== 'string' || !/^[a-f0-9]{32}$/.test(req.trace)))
          throw new Error('Invalid trace ID.');
        return { ...snapshot(), capture: this.buffer.capture(req.trace) };
      default:
        throw new Error('Unknown trace operation.');
    }
    this.emit();
    return { ...snapshot(), recent: this.buffer.list(), ...(this.token ? { token: this.token } : {}) };
  }
}

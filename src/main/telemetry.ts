import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { parseOTLP } from '../shared/otlp.js';
import type { TraceRequest, TraceSnapshot } from '../shared/telemetry.js';
import { TraceBuffer } from './traceBuffer.js';

const lifetime = 60 * 60 * 1000;
const route = '/v1/traces';
const maxBytes = 512 * 1024;
const newToken = () => randomBytes(32).toString('hex');

// A single, explicitly started desktop session. Only projected spans survive
// the request. Headers, raw exports, and credentials never enter event logs.
export class TraceReceiver {
  private workspace = '';
  private server?: Server;
  private host = '';
  private token?: string;
  private expires?: number;
  private timer?: NodeJS.Timeout;
  private notify?: NodeJS.Timeout;
  private rejected = 0;
  private buffer = new TraceBuffer();
  private window = 0;
  private count = 0;
  private bytes = 0;

  constructor(private changed: (workspace: string) => void) {}

  private emit() {
    this.notify ??= setTimeout(() => {
      this.notify = undefined;
      this.changed(this.workspace);
    }, 250);
  }

  private stop() {
    clearTimeout(this.timer);
    this.host = '';
    this.token = undefined;
    this.expires = undefined;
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
    this.rejected = 0;
    this.buffer = new TraceBuffer();
  }
  private async start() {
    if (this.server) throw new Error('The local trace receiver is already running.');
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
    server.maxConnections = 12;
    server.maxRequestsPerSocket = 1;
    server.setTimeout(5000, (socket) => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('close', () => reject(new Error('Trace receiver closed.')));
        server.on('error', (error) => {
          if (server === this.server) {
            this.stop();
            this.emit();
          }
          reject(error);
        });
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string' || server !== this.server)
        throw new Error('Trace receiver closed.');
      this.host = '127.0.0.1:' + address.port;
      this.window = 0;
      this.token = newToken();
      this.expires = Date.now() + lifetime;
      this.timer = setTimeout(() => {
        if (server === this.server) {
          this.stop();
          this.emit();
        }
      }, lifetime);
    } catch {
      if (server === this.server) this.stop();
      server.close();
      throw new Error('Unable to start the local trace receiver.');
    }
  }

  private receive(server: Server, req: IncomingMessage, res: ServerResponse) {
    const { headers } = req;
    const auth = headers.authorization;
    const allowed = () =>
      server === this.server &&
      !!this.token &&
      auth === 'Bearer ' + this.token &&
      Date.now() < (this.expires ?? 0);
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
      !this.host ||
      headers.host !== this.host ||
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
    const rate = () => {
      const now = Date.now();
      if (now - this.window >= 1000 || now < this.window) {
        this.window = now;
        this.count = 0;
        this.bytes = 0;
      }
    };
    rate();
    if (++this.count > 12) return finish(429);
    // A stream can arrive in many tiny chunks. Bound retained memory by
    // payload size rather than keeping a separate Buffer object per chunk.
    const body = Buffer.alloc(length);
    let received = 0;
    req.on('data', (chunk: Buffer) => {
      if (res.writableEnded || res.destroyed) return;
      if (!allowed()) return finish(401);
      rate();
      this.bytes += chunk.length;
      if (received + chunk.length > body.length) return finish(413);
      if (this.bytes > 2 * 1024 * 1024) return finish(429);
      received += chunk.copy(body, received);
    });
    req.on('end', () => {
      if (res.writableEnded || res.destroyed) return;
      // A token rotation or workspace switch may have intervened mid-body.
      if (!allowed()) return finish(401);
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, received));
        this.buffer.append(parseOTLP(text, true));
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
    if (this.expires !== undefined && Date.now() >= this.expires) {
      this.stop();
      this.emit();
    }
    const snapshot = (): TraceSnapshot => ({
      endpoint: this.host ? 'http://' + this.host + route : undefined,
      expires: this.expires,
      rejected: this.rejected,
      ...this.buffer.counts(),
    });
    switch (req.kind) {
      case 'start':
        await this.start();
        if (this.workspace !== req.workspace || !this.token) throw new Error('Trace receiver closed.');
        break;
      case 'rotate':
        if (!this.host) throw new Error('Start the trace receiver first.');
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

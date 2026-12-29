import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

// Elapsed-time quotas must not depend on wall-clock adjustments. Request
// and byte budgets share a window, even for uploads spanning two windows.
export class RateWindow {
  private start?: number;
  private requests = 0;
  private bytes = 0;
  constructor(private clock: () => number = () => performance.now()) {}
  private advance() {
    const now = this.clock();
    if (this.start === undefined || now - this.start >= 1000) {
      this.start = now;
      this.requests = this.bytes = 0;
    }
  }
  request() {
    this.advance();
    return ++this.requests;
  }
  addBytes(size: number) {
    this.advance();
    return (this.bytes += size);
  }
}

type ListenerOptions = {
  name: string;
  connections: number;
  lifetime: number;
  receive: (server: Server, req: IncomingMessage, res: ServerResponse) => void;
  expired: () => void;
};

export class LoopbackListener {
  private server?: Server;
  private timer?: NodeJS.Timeout;
  private expiryObserved = false;
  host = '';
  expires?: number;

  constructor(private options: ListenerOptions) {}

  // An upload can observe expiry before the timer or the next IPC request.
  // Keep rejecting it even if wall time moves back. Leave the socket open
  // long enough to return the normal unauthorized response.
  private hasExpired() {
    if (this.expires !== undefined && Date.now() >= this.expires) this.expiryObserved = true;
    return this.expiryObserved;
  }

  current(server: Server) {
    return this.server === server && this.expires !== undefined && !this.hasExpired();
  }

  // Sleep can advance wall time beyond credential expiry before timers run.
  checkExpiry() {
    if (this.hasExpired()) this.options.expired();
  }

  stop() {
    const server = this.server;
    this.server = undefined;
    this.host = '';
    this.expires = undefined;
    this.expiryObserved = false;
    clearTimeout(this.timer);
    server?.close();
    server?.closeAllConnections();
  }

  async start() {
    const { name, connections, lifetime, receive, expired } = this.options;
    if (this.server) throw new Error('The ' + name + ' is already running.');
    const server = createServer(
      {
        headersTimeout: 5000,
        requestTimeout: 5000,
        keepAliveTimeout: 1000,
        maxHeaderSize: 4096,
        connectionsCheckingInterval: 1000,
      },
      (req, res) => receive(server, req, res),
    );
    this.server = server;
    server.maxConnections = connections;
    server.maxRequestsPerSocket = 1;
    server.setTimeout(5000, (socket) => socket.destroy());
    // A delayed expiry or error from a stopped listener must never revoke
    // the credentials issued by its replacement.
    const expire = () => {
      if (this.server === server) expired();
    };
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('close', () => reject(new Error('Listener closed.')));
        server.on('error', (error) => {
          expire();
          reject(error);
        });
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string' || this.server !== server)
        throw new Error('Listener closed.');
      this.host = '127.0.0.1:' + address.port;
      this.expires = Date.now() + lifetime;
      this.timer = setTimeout(expire, lifetime);
    } catch {
      if (this.server === server) this.stop();
      else server.close();
      throw new Error('Unable to start the ' + name + '.');
    }
  }
}

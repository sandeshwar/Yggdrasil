import { createConnection, type Socket } from 'node:net';
import { validPort } from '../../shared/debugger.js';

type Command =
  | 'initialize'
  | 'attach'
  | 'configurationDone'
  | 'threads'
  | 'stackTrace'
  | 'pause'
  | 'continue'
  | 'stepIn'
  | 'stepOut'
  | 'next'
  | 'setBreakpoints';
export type Body = Record<string, unknown>;
type Pending = {
  command: Command;
  resolve: (body: Body) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
};
const timeout = 6000;
const malformed = 'Invalid response from the local debug adapter.';
const unavailable = 'Check the adapter port and local process.';
const lost = 'The debug adapter disconnected.';

export function object(value: unknown): value is Body {
  return typeof value === 'object' && !!value && !Array.isArray(value);
}

// DAP framing counts UTF-8 bytes, not JS characters. Read each byte once,
// including when a socket splits a header or coalesces several responses.
class Decoder {
  private header = Buffer.alloc(1024);
  private payload?: Buffer;
  private offset = 0;
  private decoder = new TextDecoder('utf8', { fatal: true });
  get partial() {
    return !!this.payload || this.offset > 0;
  }
  push(data: Buffer, receive: (packet: Body) => void) {
    let start = 0;
    while (start < data.length) {
      if (!this.payload) {
        if (this.offset === this.header.length) throw new Error(malformed);
        this.header[this.offset++] = data[start++];
        if (this.offset < 4 || this.header.readUInt32BE(this.offset - 4) !== 0x0d0a0d0a) continue;
        const header = this.header.toString('latin1', 0, this.offset);
        const match = /^Content-Length: *([1-9][0-9]{0,6})\r\n\r\n$/i.exec(header);
        if (!match || +match[1] > 2 * 1024 * 1024) throw new Error(malformed);
        this.payload = Buffer.allocUnsafe(+match[1]);
        this.offset = 0;
      }
      const n = data.copy(this.payload, this.offset, start);
      start += n;
      this.offset += n;
      if (this.offset !== this.payload.length) continue;
      const packet: unknown = JSON.parse(this.decoder.decode(this.payload));
      if (!object(packet)) throw new Error(malformed);
      this.payload = undefined;
      this.offset = 0;
      receive(packet);
    }
  }
}

export class AdapterChannel {
  private socket: Socket;
  private decoder = new Decoder();
  private closed = false;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private init?: Omit<Pending, 'command'>;
  private ready = false;
  private frameTimer?: NodeJS.Timeout;
  private since = performance.now();
  private bytes = 0;
  private messages = 0;

  constructor(
    port: number,
    private receive: (event: string, body: Body) => void,
    private disconnected: (notice: string) => void,
  ) {
    if (!validPort(port)) throw new Error(unavailable);
    this.socket = createConnection({ host: '127.0.0.1', family: 4, port });
    this.socket.on('error', () => this.end(unavailable));
    this.socket.on('close', () => this.end(lost));
    this.socket.on('data', (data: Buffer) => {
      if (this.closed) return;
      const now = performance.now();
      if (now - this.since > 1000) {
        this.bytes = this.messages = 0;
        this.since = now;
      }
      this.bytes += data.length;
      if (this.bytes > 8 * 1024 * 1024) return this.end('Debug adapter traffic exceeded the local limit.');
      try {
        this.decoder.push(data, (packet) => {
          if (this.closed) return;
          if (++this.messages > 1024) throw new Error(malformed);
          clearTimeout(this.frameTimer);
          this.frameTimer = undefined;
          this.message(packet);
        });
        if (!this.closed && this.decoder.partial) this.frameTimer ??= this.deadline();
      } catch {
        this.end(malformed);
      }
    });
  }
  private deadline() {
    return setTimeout(() => this.end('The debug adapter timed out. Check the runtime and ports.'), timeout);
  }
  private message(packet: Body) {
    const { type, event, request_seq: id, command, body } = packet;
    if (body !== undefined && !object(body)) throw new Error(malformed);
    // Never service reverse requests such as runInTerminal or startDebugging.
    if (type === 'request') return this.end('The adapter requested an unsupported client operation.');
    if (type === 'event' && typeof event === 'string') {
      if (event === 'initialized') {
        this.ready = true;
        if (this.init) {
          clearTimeout(this.init.timer);
          this.init.resolve({});
          this.init = undefined;
        }
      } else this.receive(event, body ?? {});
      return;
    }
    if (type !== 'response' || typeof id !== 'number') throw new Error(malformed);
    const request = this.pending.get(id);
    if (!request || command !== request.command) throw new Error(malformed);
    clearTimeout(request.timer);
    this.pending.delete(id);
    if (packet.success === true) request.resolve(body ?? {});
    else
      request.reject(
        new Error('The adapter declined ' + request.command + '. Check the process and selected thread.'),
      );
  }
  initialized() {
    return new Promise<Body>((resolve, reject) => {
      if (this.closed) return reject(new Error(lost));
      if (this.ready) return resolve({});
      this.init = { resolve, reject, timer: this.deadline() };
    });
  }
  // Apply stateful replies before decoding subsequent events in the same read.
  send(command: Command, args: Body = {}, onReply?: (body: Body) => void) {
    return new Promise<Body>((resolve, reject) => {
      if (this.closed) return reject(new Error(lost));
      if (this.pending.size >= 12) return reject(new Error('Too many pending debug requests.'));
      const id = ++this.seq;
      this.pending.set(id, {
        resolve(body) {
          try {
            onReply?.(body);
            resolve(body);
          } catch (error) {
            reject(error);
          }
        },
        reject,
        command,
        timer: this.deadline(),
      });
      this.socket.write(this.encode(id, command, args));
    });
  }
  private encode(seq: number, command: Command | 'disconnect', args: Body) {
    const json = JSON.stringify({ type: 'request', seq, command, arguments: args });
    return 'Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json;
  }
  end(why?: string) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.frameTimer);
    if (this.init) {
      clearTimeout(this.init.timer);
      this.init.reject(new Error(why || lost));
      this.init = undefined;
    }
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(why || lost));
    }
    this.pending.clear();
    if (!why && this.socket.readyState === 'open' && !this.socket.connecting) {
      this.socket.end(this.encode(++this.seq, 'disconnect', { terminateDebuggee: false }));
      const timer = setTimeout(() => this.socket.destroy(), 1000);
      this.socket.once('close', () => clearTimeout(timer));
    } else this.socket.destroy();
    this.disconnected(why || lost);
  }
}

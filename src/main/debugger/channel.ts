import WebSocket from 'ws';
import { localInspector } from '../../shared/debugger.js';

// This transport never accepts renderer-supplied protocol messages.
type Command =
  | 'Debugger.enable'
  | 'Debugger.pause'
  | 'Debugger.resume'
  | 'Debugger.stepInto'
  | 'Debugger.stepOut'
  | 'Debugger.stepOver'
  | 'Debugger.setBreakpointByUrl'
  | 'Debugger.removeBreakpoint'
  | 'Runtime.runIfWaitingForDebugger'
  | 'Runtime.getProperties';
type Pending = {
  resolve: (reply: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
const timeout = 6000;

export class Channel {
  private socket: WebSocket;
  private serial = 0;
  private pending = new Map<number, Pending>();
  private closed = false;

  constructor(
    url: string,
    private receive: (method: string, params: unknown) => void,
    private lost: (why: string) => void,
  ) {
    if (!localInspector(url)) throw new Error('Use a Node inspector URL on 127.0.0.1.');
    this.socket = new WebSocket(url, {
      agent: false,
      followRedirects: false,
      handshakeTimeout: timeout,
      maxPayload: 2 * 1024 * 1024,
      perMessageDeflate: false,
    });
    this.socket.on('error', () => this.end('Inspector unavailable. Check the URL and local process.'));
    this.socket.on('close', () => this.end('The inspector connection closed.'));
    this.socket.on('message', (data, binary) => {
      if (this.closed) return;
      try {
        if (binary) throw new Error();
        const { id, method, params, result, error } = JSON.parse(data.toString());
        if (typeof method === 'string') {
          this.receive(method, params);
        } else {
          const command = this.pending.get(id);
          if (!command) return;
          this.pending.delete(id);
          clearTimeout(command.timer);
          if (error)
            command.reject(new Error('Node declined that debugger command. Check the current stop.'));
          else command.resolve(result);
        }
      } catch {
        this.end('Unexpected inspector response. Reconnect to a trusted Node process.');
      }
    });
  }

  async enable() {
    await new Promise<void>((resolve, reject) => {
      this.pending.set(0, { resolve: () => resolve(), reject, timer: this.deadline() });
      this.socket.once('open', () => {
        if (this.closed) return;
        clearTimeout(this.pending.get(0)?.timer);
        this.pending.delete(0);
        resolve();
      });
    });
    await this.send('Debugger.enable');
  }

  private deadline() {
    return setTimeout(() => this.end('The local inspector timed out.'), timeout);
  }
  send<T = unknown>(method: Command, params: object = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.closed || this.socket.readyState !== WebSocket.OPEN) {
        reject(new Error('Debugger disconnected.'));
        return;
      }
      const id = ++this.serial;
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer: this.deadline() });
      this.socket.send(JSON.stringify({ id, method, params }), (error) => {
        if (error) this.end('Unable to reach the inspector.');
      });
    });
  }

  end(why = '') {
    if (this.closed) return;
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(why || 'Debugger disconnected.'));
    }
    this.pending.clear();
    this.socket.terminate();
    this.lost(why);
  }
}

import { join } from 'node:path';
import {
  validPort,
  type AdapterOptions,
  type Breakpoint,
  type DebugAction,
  type DebugState,
  type SourcePoint,
} from '../../shared/debugger.js';
import { label, type Project } from './source.js';
import { AdapterChannel, object, type Body } from './adapterChannel.js';
import { checkPoint, stack, validLine } from './adapterSource.js';

const invalid = 'Choose a supported adapter and valid loopback ports.';
const stale = 'The process moved. Select a current thread or frame.';
const busy = 'Wait for the current debugger operation.';
const methods = { resume: 'continue', stepOver: 'next', stepInto: 'stepIn', stepOut: 'stepOut' } as const;
const loopback = '127.0.0.1';
type Thread = { id: number; name: string };
type Point = Breakpoint & { id?: number };

function validId(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
}

// These profiles specify the complete adapter configuration. Never relay
// arbitrary launch settings, process IDs, command strings or host names.
function profile({ adapter, port, targetPort }: AdapterOptions) {
  if (!validPort(port)) throw new Error(invalid);
  if (adapter === 'java' || adapter === 'rust') {
    if (!validPort(targetPort) || targetPort === port) throw new Error(invalid);
    if (adapter === 'java') return { type: 'java', hostName: loopback, port: targetPort };
    return { type: 'lldb-dap', 'gdb-remote-hostname': loopback, 'gdb-remote-port': targetPort };
  }
  if (targetPort !== undefined) throw new Error(invalid);
  if (adapter === 'python')
    return { type: 'debugpy', connect: { host: loopback, port }, justMyCode: true, subProcess: false };
  if (adapter === 'go') return { type: 'go', mode: 'remote', host: loopback, port };
  throw new Error(invalid);
}

export class AdapterTarget {
  private socket?: AdapterChannel;
  private state: DebugState;
  private closed = false;
  private busy = true;
  private sequence = 0;
  private threads: Thread[] = [];
  private points: Point[] = [];
  private earlyStop?: { reason: string; preferred?: number };
  private suspended = new Set<number>();
  // Until the threads reply arrives, remember any exceptions to an all-stop.
  private resumedWhileListing?: Set<number>;
  private allStopped = false;
  private focus?: number;
  private resolving = false;
  constructor(
    readonly project: Project,
    readonly connection: string,
    private notify: (state: DebugState) => void,
    private dispose: () => void,
  ) {
    this.state = {
      workspace: project.project.id,
      connection,
      status: 'connecting',
      started: true,
      breakpoints: [],
      stops: [],
    };
  }
  private publish(next: Partial<DebugState> = {}) {
    if (this.closed) return;
    const breakpoints = this.points.map(({ path, line, bound }) => ({ path, line, bound }));
    this.state = { ...this.state, ...next, breakpoints };
    this.notify(this.state);
  }
  async open(options: AdapterOptions) {
    try {
      const args = profile(options);
      this.publish({ adapter: options.adapter });
      const point = options.breakpoint;
      if (point !== undefined) {
        if (!object(point)) throw new Error(invalid);
        await checkPoint(this.project, options.adapter, point);
      }
      if (this.closed) throw new Error('Debugger disconnected.');
      const socket = (this.socket = new AdapterChannel(
        options.port,
        (event, body) => this.receive(event, body),
        (why) => this.close(why),
      ));
      const caps = await socket.send('initialize', {
        clientID: 'yggdrasil',
        clientName: 'Yggdrasil',
        adapterID: args.type,
        pathFormat: 'path',
        linesStartAt1: true,
        columnsStartAt1: true,
        supportsRunInTerminalRequest: false,
        supportsStartDebuggingRequest: false,
      });
      // debugpy may defer its attach reply until configurationDone. Others
      // respond before sending initialized. Both orders must be accepted.
      await Promise.all([
        socket.send('attach', { name: 'Yggdrasil', request: 'attach', ...args }),
        socket.initialized().then(async () => {
          if (point) await this.breakpoint('add', point);
          if (caps.supportsConfigurationDoneRequest === true) await socket.send('configurationDone');
        }),
      ]);
      if (this.closed) throw new Error('Debugger disconnected.');
      this.publish({ status: 'attached' });
      const first = this.earlyStop;
      this.earlyStop = undefined;
      if (first && !this.closed) this.resolveStop(first.reason, first.preferred);
    } catch (error) {
      this.close('Could not attach. Check the trusted local adapter and target.');
      throw error;
    } finally {
      this.busy = false;
    }
  }
  close(notice?: string) {
    if (this.closed) return;
    this.closed = true;
    this.sequence++;
    this.dispose();
    this.socket?.end();
    this.threads = [];
    this.points = [];
    this.earlyStop = undefined;
    this.notify({
      workspace: this.project.project.id,
      connection: this.connection,
      status: 'disconnected',
      started: false,
      notice,
      breakpoints: [],
      stops: [],
    });
  }
  private receive(event: string, body: Body) {
    if (this.closed) return;
    if (event === 'terminated' || event === 'exited') return this.close('The debug session ended.');
    if (event === 'breakpoint' && object(body.breakpoint) && validId(body.breakpoint.id)) {
      const result = body.breakpoint;
      const id = body.breakpoint.id;
      const bound =
        body.reason !== 'removed' && result.verified === true && validLine(result.line)
          ? result.line
          : undefined;
      const point = this.points.find((p) => p.id === id);
      if (point) {
        point.bound = bound;
        this.publish();
      }
    }
    // A stopped thread can exit without a continued event. Retire it
    // before a pending stack or a later partial resume can select it again.
    if (event === 'thread' && body.reason === 'exited' && validId(body.threadId)) {
      if (this.suspended.has(body.threadId) || this.resumedWhileListing) this.releaseThread(body.threadId);
      return;
    }
    if (event === 'continued') {
      // Unlike a continue response, an event defaults to just its named thread.
      if (body.allThreadsContinued !== true && validId(body.threadId)) this.releaseThread(body.threadId);
      else this.running();
    }
    if (event === 'stopped') {
      const preferred = validId(body.threadId) ? body.threadId : undefined;
      const reason = label(body.reason, 50) || 'Pause';
      this.allStopped = body.allThreadsStopped === true;
      if (this.allStopped) this.resumedWhileListing = new Set();
      if (preferred !== undefined) {
        this.resumedWhileListing?.delete(preferred);
        if (!this.suspended.has(preferred) && this.suspended.size >= 64)
          this.suspended.delete(this.suspended.values().next().value!);
        this.suspended.add(preferred);
      }
      if (this.state.status === 'connecting') {
        this.earlyStop = { reason, preferred };
        return;
      }
      this.resolveStop(reason, preferred);
    }
  }
  private resolveStop(reason: string, preferred?: number, refresh = true) {
    const seq = ++this.sequence;
    this.resolving = true;
    this.focus = undefined;
    void this.stopped(reason, preferred, seq, refresh)
      .catch(() => {
        if (seq === this.sequence) this.close('Could not read the stopped threads.');
      })
      .finally(() => {
        if (seq === this.sequence) this.resolving = false;
      });
  }
  private releaseThread(id: number) {
    this.allStopped = false;
    this.suspended.delete(id);
    if (this.resumedWhileListing) {
      if (!this.resumedWhileListing.has(id) && this.resumedWhileListing.size >= 1024)
        return this.close('Too many thread changes while reading the stop.');
      this.resumedWhileListing.add(id);
      return;
    }
    if (!this.suspended.size) return this.running();
    if (this.focus === id) {
      // Invalidate the resumed thread's pending stack, even if it arrives last.
      this.resolveStop('Paused thread', undefined, false);
    } else if (!this.resolving && this.state.pause?.threads?.allStopped) {
      const pause = this.state.pause;
      this.publish({ pause: { ...pause, threads: { ...pause.threads!, allStopped: false } } });
    }
  }
  private running() {
    this.sequence++;
    this.threads = [];
    this.suspended.clear();
    this.resumedWhileListing = undefined;
    this.earlyStop = undefined;
    this.focus = undefined;
    this.allStopped = false;
    this.resolving = false;
    if (this.state.status !== 'connecting')
      this.publish({ status: 'attached', pause: undefined, notice: undefined });
  }
  private async list(preferred?: number) {
    const { threads } = await this.socket!.send('threads');
    if (!Array.isArray(threads)) throw new Error('No threads available.');
    const found = new Map<number, Thread>();
    for (const row of threads.slice(0, 64)) {
      if (!object(row) || !validId(row.id)) continue;
      found.set(row.id, { id: row.id, name: label(row.name, 80) || 'Thread' });
    }
    if (preferred !== undefined && !found.has(preferred)) {
      if (found.size === 64) found.delete([...found.keys()][63]);
      found.set(preferred, { id: preferred, name: 'Stopped thread' });
    }
    if (!found.size) throw new Error('No threads available.');
    return [...found.values()];
  }
  private async frames(index: number, seq: number) {
    const thread = this.threads[index];
    const reply = await this.socket!.send('stackTrace', { threadId: thread.id, startFrame: 0, levels: 64 });
    return stack(this.project, this.state.adapter!, reply, () => seq === this.sequence);
  }
  private async stopped(reason: string, preferred: number | undefined, seq: number, refresh: boolean) {
    const threads = refresh ? await this.list(preferred) : this.threads;
    if (seq !== this.sequence) return;
    this.threads = threads;
    if (this.resumedWhileListing) {
      const resumed = this.resumedWhileListing;
      this.suspended = new Set(threads.filter((t) => !resumed.has(t.id)).map((t) => t.id));
      this.resumedWhileListing = undefined;
    } else if (preferred === undefined && !this.suspended.size && refresh) {
      this.suspended.add(threads[0].id);
    }
    const selected =
      preferred !== undefined && this.suspended.has(preferred)
        ? threads.findIndex((t) => t.id === preferred)
        : threads.findIndex((t) => this.suspended.has(t.id));
    if (selected < 0) return this.running();
    this.focus = threads[selected].id;
    const id = (this.state.stops[this.state.stops.length - 1]?.id ?? 0) + 1;
    let notice: string | undefined;
    const { frames, hidden } = await this.frames(selected, seq).catch(() => {
      notice = 'The adapter could not return a stack for this thread.';
      return { frames: [], hidden: 0 };
    });
    if (seq !== this.sequence) return;
    const top = frames[0]?.depth === 0 ? frames[0] : undefined;
    this.publish({
      status: 'paused',
      notice,
      pause: {
        id,
        reason,
        frames,
        hidden,
        threads: { selected, names: threads.map((t) => t.name), allStopped: this.allStopped },
      },
      stops: [...this.state.stops.slice(-39), { id, reason, top }],
    });
  }
  async command(req: DebugAction) {
    if (this.closed || this.busy || this.resolving || !this.socket) throw new Error(busy);
    const seq = this.sequence;
    this.busy = true;
    try {
      const pause = this.state.pause;
      switch (req.kind) {
        case 'pause': {
          if (pause) throw new Error('The process is already paused.');
          const [thread] = await this.list();
          if (seq !== this.sequence) throw new Error(stale);
          await this.socket.send('pause', { threadId: thread.id });
          return;
        }
        case 'thread': {
          if (
            !pause?.threads ||
            req.stop !== pause.id ||
            !pause.threads.allStopped ||
            !validId(req.index) ||
            !this.threads[req.index]
          )
            throw new Error(stale);
          const next = await this.frames(req.index, seq);
          if (seq !== this.sequence || !this.allStopped) throw new Error(stale);
          this.focus = this.threads[req.index].id;
          this.publish({
            notice: undefined,
            pause: { ...pause, ...next, threads: { ...pause.threads, selected: req.index } },
          });
          return;
        }
        case 'resume':
        case 'stepInto':
        case 'stepOver':
        case 'stepOut': {
          if (!pause?.threads || req.stop !== pause.id) throw new Error(stale);
          const selected = this.threads[pause.threads.selected];
          await this.socket.send(methods[req.kind], { threadId: selected.id }, (result) => {
            if (seq !== this.sequence) return;
            if (result.allThreadsContinued === false) this.releaseThread(selected.id);
            else this.running();
          });
          return;
        }
        case 'add':
        case 'remove':
          await this.breakpoint(req.kind, req);
          return;
        default:
          throw new Error('Unsupported adapter action.');
      }
    } finally {
      this.busy = false;
    }
  }
  private async breakpoint(kind: 'add' | 'remove', { path, line }: SourcePoint) {
    const prior = this.points.filter((p) => p.path === path);
    const exists = prior.some((p) => p.line === line);
    if (kind === 'add') {
      if (exists) throw new Error('A breakpoint already exists on that line.');
      if (this.points.length >= 32) throw new Error('Remove a breakpoint first. The limit is 32.');
      await checkPoint(this.project, this.state.adapter!, { path, line });
    } else if (!exists) throw new Error('That breakpoint was already removed.');
    // DAP replaces the complete set for this file on every request.
    const lines = prior.map((p) => p.line).filter((n) => n !== line);
    if (kind === 'add') lines.push(line);
    await this.socket!.send(
      'setBreakpoints',
      {
        source: { path: join(this.project.root, path) },
        breakpoints: lines.map((line) => ({ line })),
      },
      (reply) => this.replaceBreakpoints(path, lines, reply),
    );
  }

  private replaceBreakpoints(path: string, lines: number[], reply: Body) {
    const rows = reply.breakpoints;
    if (!Array.isArray(rows) || rows.length !== lines.length || !rows.every(object)) {
      this.close('Unexpected breakpoint response. Check the adapter before reconnecting.');
      throw new Error('Unable to confirm breakpoints.');
    }
    this.points = this.points.filter((p) => p.path !== path);
    for (const [index, n] of lines.entries()) {
      const row = rows[index];
      const bound = row.verified === true ? (validLine(row.line) ? row.line : n) : undefined;
      const id = validId(row.id) ? row.id : undefined;
      this.points.push({ path, line: n, bound, id });
    }
    this.publish();
  }
}

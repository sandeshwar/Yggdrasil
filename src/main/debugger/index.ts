import type { Debugger, Runtime } from 'node:inspector';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Channel } from './channel.js';
import { AdapterTarget } from './adapter.js';
import { indexed, label, verifiedVersion, script, variable, type Project, type Script } from './source.js';
import {
  localInspector,
  type DebugAction,
  type DebugRequest,
  type DebugState,
  type DebugFrame,
  type Breakpoint,
  type LocalVariable,
  type SourcePoint,
} from '../../shared/debugger.js';

type Notify = (state: DebugState) => void;
const stale = 'The process moved to another stop. Select a frame again.';
const bad = 'Invalid debugger action.';
const methods = {
  resume: 'Debugger.resume',
  stepInto: 'Debugger.stepInto',
  stepOut: 'Debugger.stepOut',
  stepOver: 'Debugger.stepOver',
} as const;

function validLine(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 2000000;
}

// A single connection belongs to the active index and one mounted view.
// Neither runtime IDs, absolute paths nor socket messages cross the bridge.
export class NodeDebugger {
  private current?: Target | AdapterTarget;
  constructor(private notify: Notify) {}
  close() {
    this.current?.close();
  }
  async request(project: Project, req: DebugRequest): Promise<void> {
    if (
      !req ||
      req.workspace !== project.project.id ||
      req.workspace === 'demo' ||
      typeof req.connection !== 'string' ||
      !/^[a-zA-Z0-9-]{1,64}$/.test(req.connection)
    )
      throw new Error(bad);
    if (req.kind === 'adapter') {
      if (this.current) throw new Error('Disconnect the active debugger first.');
      const target = new AdapterTarget(project, req.connection, this.notify, () => {
        if (this.current === target) this.current = undefined;
      });
      this.current = target;
      return target.open(req);
    }
    if (req.kind === 'attach') {
      if (!localInspector(req.url)) throw new Error('Paste the full Node inspector URL on 127.0.0.1.');
      if (this.current) throw new Error('Disconnect the active debugger first.');
      const target = new Target(project, req.connection, this.notify, () => {
        if (this.current === target) this.current = undefined;
      });
      this.current = target;
      return target.open(req.url);
    }
    const target = this.current;
    if (!target || target.project !== project || target.connection !== req.connection) {
      if (req.kind === 'detach') return;
      throw new Error('Reconnect to the local process.');
    }
    if (req.kind === 'detach') return target.close();
    return target.command(req);
  }
}

class Target {
  private channel?: Channel;
  private state: DebugState;
  private sequence = 0;
  private busy = false;
  private closed = false;
  private scripts = new Map<string, Script>();
  private points = new Map<string, Breakpoint>();
  private scopes = new Map<number, { script: Script; scopes: { type: string; objectId: string }[] }>();
  constructor(
    readonly project: Project,
    readonly connection: string,
    private notify: Notify,
    private dispose: () => void,
  ) {
    this.state = {
      workspace: project.project.id,
      connection,
      status: 'connecting',
      started: false,
      breakpoints: [],
      stops: [],
    };
  }
  private publish(update: Partial<DebugState> = {}) {
    if (this.closed) return;
    this.state = { ...this.state, ...update, breakpoints: [...this.points.values()] };
    this.notify(this.state);
  }
  async open(url: string) {
    this.busy = true;
    try {
      this.publish();
      this.channel = new Channel(
        url,
        (name, payload) => this.receive(name, payload),
        (why) => this.close(why),
      );
      await this.channel.enable();
      if (this.state.status === 'connecting') this.publish({ status: 'attached' });
    } catch {
      this.close('Could not attach to the local inspector.');
      throw new Error('Could not attach. Check the Node inspector URL and process.');
    } finally {
      this.busy = false;
    }
  }
  close(notice?: string) {
    if (this.closed) return;
    this.closed = true;
    this.dispose();
    this.channel?.end();
    this.scopes.clear();
    this.scripts.clear();
    this.points.clear();
    this.notify({
      workspace: this.project.project.id,
      connection: this.connection,
      status: 'disconnected',
      notice,
      breakpoints: [],
      stops: [],
      started: false,
    });
  }

  async command(req: DebugAction) {
    const socket = this.channel;
    if (!socket || this.closed || this.busy) throw new Error('Wait for the current debugger operation.');
    this.busy = true;
    try {
      const { pause, started } = this.state;
      switch (req.kind) {
        case 'start':
          if (pause || started) throw new Error('The target has already started.');
          await socket.send('Runtime.runIfWaitingForDebugger');
          this.publish({ started: true });
          return;
        case 'pause':
          if (pause) throw new Error('The target is already paused.');
          await socket.send('Debugger.pause');
          return;
        case 'resume':
        case 'stepInto':
        case 'stepOver':
        case 'stepOut':
          if (!pause || pause.id !== req.stop) throw new Error(stale);
          await socket.send(methods[req.kind]);
          return;
        case 'hide':
          if (!pause || pause.id !== req.stop) throw new Error(stale);
          this.publish({ pause: { ...pause, locals: undefined } });
          return;
        case 'locals':
          if (!pause || pause.id !== req.stop) throw new Error(stale);
          return await this.locals(socket, req.stop, req.index);
        case 'add':
        case 'remove':
          return await this.breakpoint(socket, req.kind, { path: req.path, line: req.line });
        default:
          throw new Error(bad);
      }
    } finally {
      this.busy = false;
    }
  }

  private async breakpoint(socket: Channel, kind: 'add' | 'remove', loc: SourcePoint) {
    const existing = [...this.points.entries()].find(
      ([, item]) => item.path === loc.path && item.line === loc.line,
    );
    if (kind === 'remove') {
      if (!existing) throw new Error('That breakpoint was already removed.');
      await socket.send('Debugger.removeBreakpoint', { breakpointId: existing[0] });
      this.points.delete(existing[0]);
    } else {
      if (existing) throw new Error('A breakpoint already exists on that line.');
      if (this.points.size >= 32) throw new Error('Remove a breakpoint first. The limit is 32.');
      await indexed(this.project, loc);
      const url = pathToFileURL(join(this.project.root, loc.path)).href;
      const result = await socket.send<Debugger.SetBreakpointByUrlReturnType>('Debugger.setBreakpointByUrl', {
        url,
        lineNumber: loc.line - 1,
      });
      if (typeof result?.breakpointId !== 'string' || result.breakpointId.length > 16384)
        throw new Error('Node returned an invalid breakpoint.');
      const actual = result.locations?.[0]?.lineNumber;
      this.points.set(result.breakpointId, { ...loc, bound: validLine(actual) ? actual + 1 : undefined });
    }
    this.publish();
  }

  private receive(name: string, data: unknown) {
    if (this.closed) return;
    if (name === 'Debugger.scriptParsed') {
      const p = data as Debugger.ScriptParsedEventDataType;
      if (typeof p.scriptId !== 'string' || p.scriptId.length > 64) return;
      this.scripts.delete(p.scriptId);
      if (this.scripts.size >= 16000) {
        if (!this.state.limited) this.publish({ limited: true });
        return;
      }
      const src = script(this.project.root, p);
      if (src) this.scripts.set(p.scriptId, src);
    } else if (name === 'Debugger.breakpointResolved') {
      const p = data as Debugger.BreakpointResolvedEventDataType;
      const loc = this.points.get(p.breakpointId);
      if (loc && validLine(p.location?.lineNumber)) {
        this.points.set(p.breakpointId, { ...loc, bound: p.location.lineNumber + 1 });
        this.publish();
      }
    } else if (name === 'Debugger.paused') {
      void this.paused(data as Debugger.PausedEventDataType).catch(() =>
        this.close('Invalid pause data from Node.'),
      );
    } else if (name === 'Debugger.resumed') {
      this.scopes.clear();
      this.sequence++;
      this.publish({ status: 'attached', pause: undefined, started: true });
    }
  }

  private async paused(payload: Debugger.PausedEventDataType) {
    const seq = ++this.sequence;
    this.scopes.clear();
    if (!Array.isArray(payload.callFrames)) throw new Error(bad);
    const reason = payload.hitBreakpoints?.length ? 'Breakpoint' : label(payload.reason, 50) || 'Pause';
    const id = (this.state.stops[this.state.stops.length - 1]?.id ?? 0) + 1;
    const frames: DebugFrame[] = [];
    const checked = new Map<Script, string | undefined>();
    for (const [depth, frame] of payload.callFrames.slice(0, 64).entries()) {
      if (frames.length >= 24) break;
      const { scriptId, lineNumber, columnNumber } = frame.location;
      const src = this.scripts.get(scriptId);
      if (!src || !validLine(lineNumber) || !validLine(columnNumber)) continue;
      const line = lineNumber + 1;
      if (!checked.has(src)) {
        if (checked.size >= 8) continue;
        try {
          await indexed(this.project, { path: src.path, line });
          if (this.closed || this.sequence !== seq) return;
          checked.set(src, verifiedVersion(this.project, src));
        } catch {
          checked.set(src, undefined);
        }
      }
      if (this.closed || this.sequence !== seq) return;
      const hash = checked.get(src);
      if (!hash) continue;
      const scopes = frame.scopeChain
        .slice(0, 32)
        .filter(
          ({ type, object }) =>
            ['local', 'block', 'catch'].includes(type) &&
            typeof object?.objectId === 'string' &&
            object.objectId.length <= 256,
        )
        .map(({ type, object }) => ({ type, objectId: object.objectId! }));
      this.scopes.set(frames.length, { script: src, scopes });
      frames.push({
        name: label(frame.functionName) || 'Anonymous',
        depth,
        path: src.path,
        hash,
        line,
        column: columnNumber + 1,
      });
    }
    if (this.closed || this.sequence !== seq) return;
    const top = frames[0]?.depth === 0 ? frames[0] : undefined;
    this.publish({
      started: true,
      status: 'paused',
      pause: { id, reason, frames, hidden: payload.callFrames.length - frames.length },
      stops: [...this.state.stops.slice(-39), { id, top, reason }],
    });
  }

  private async locals(socket: Channel, stop: number, index: number) {
    const saved = this.scopes.get(index);
    if (!saved || !this.state.pause) throw new Error('Choose an indexed stack frame.');
    const { script, scopes } = saved;
    const frame = this.state.pause.frames[index];
    await indexed(this.project, frame);
    if (!frame.hash || verifiedVersion(this.project, script) !== frame.hash)
      throw new Error('The indexed source no longer matches this paused script.');
    const entries: LocalVariable[] = [];
    let limited = scopes.length > 4;
    for (const scope of scopes.slice(0, 4)) {
      if (this.state.pause?.id !== stop || this.closed) throw new Error(stale);
      const { result, exceptionDetails } = await socket.send<Runtime.GetPropertiesReturnType>(
        'Runtime.getProperties',
        {
          objectId: scope.objectId,
          ownProperties: true,
          generatePreview: false,
        },
      );
      if (exceptionDetails || !Array.isArray(result))
        throw new Error('No local variables available for this frame.');
      for (const property of result) {
        if (entries.length >= 64) {
          limited = true;
          break;
        }
        const item = variable(scope.type, property);
        if (item) entries.push(item);
      }
    }
    if (this.state.pause?.id !== stop || this.closed) throw new Error(stale);
    this.publish({ pause: { ...this.state.pause, locals: { index, entries, limited } } });
  }
}

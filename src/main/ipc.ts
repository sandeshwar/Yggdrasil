import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import type { Session } from './session.js';
import type { AgentFeed } from './feed.js';
import type { TraceReceiver } from './telemetry.js';
import type { NodeDebugger } from './debugger/index.js';
import type { GitHub } from './github.js';
import type { FeedRequest } from '../shared/live.js';
import type { TraceRequest } from '../shared/telemetry.js';
import type { DebugRequest } from '../shared/debugger.js';
import type { GitHubRequest } from '../shared/github.js';

// Only main registers named channels. Check the frame before inspecting any
// arguments. One-way messages have no reply, so ignore untrusted senders.
export function trustedRegistrar(
  ipc: Pick<IpcMain, 'handle' | 'on'>,
  trusted: (event: IpcMainInvokeEvent | IpcMainEvent) => boolean,
  requireWorkspace: (id: string) => Session,
) {
  function handle(channel: string, handler: (...args: any[]) => unknown) {
    ipc.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error('Unknown renderer.');
      return handler(...args);
    });
  }
  function on(channel: string, listener: (...args: any[]) => void) {
    ipc.on(channel, (event, ...args) => {
      if (trusted(event)) listener(...args);
    });
  }
  function workspace(channel: string, handler: (current: Session, id: string, ...args: any[]) => unknown) {
    handle(channel, (id, ...args) => handler(requireWorkspace(id), id, ...args));
  }
  function request<R extends { workspace: string }>(
    channel: string,
    handler: (current: Session, req: R) => unknown,
  ) {
    handle(channel, (req: R) => handler(requireWorkspace(req?.workspace), req));
  }
  return { handle, on, workspace, request };
}

export function registerLiveServices(
  ipc: ReturnType<typeof trustedRegistrar>,
  {
    feed,
    telemetry,
    inspector,
    github,
  }: {
    feed: AgentFeed;
    telemetry: TraceReceiver;
    inspector: NodeDebugger;
    github: GitHub;
  },
) {
  ipc.request('feed:request', (_, req: FeedRequest) => feed.request(req));
  ipc.request('telemetry:request', (_, req: TraceRequest) => {
    if (req.workspace === 'demo') throw new Error('Open a local workspace first.');
    return telemetry.request(req);
  });
  ipc.request('debug:request', (current, req: DebugRequest) => inspector.request(current, req));
  ipc.request('github:request', (_, req: GitHubRequest) => github.request(req));
  ipc.on('github:cancel', () => github.cancel());
}

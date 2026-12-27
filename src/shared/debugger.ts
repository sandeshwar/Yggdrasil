export type DebugAction =
  | { kind: 'attach'; url: string }
  | { kind: 'detach' | 'start' | 'pause' }
  | { kind: 'resume' | 'stepOver' | 'stepInto' | 'stepOut'; stop: number }
  | { kind: 'hide'; stop: number }
  | { kind: 'locals'; stop: number; index: number }
  | { kind: 'add' | 'remove'; path: string; line: number };
export type DebugIdentity = { workspace: string; connection: string };
export type DebugRequest = DebugIdentity & DebugAction;
export type SourcePoint = { path: string; line: number };
export type Breakpoint = SourcePoint & { bound?: number };
export type DebugFrame = SourcePoint & { name: string; column: number; depth: number };
export type LocalVariable = { name: string; value: string; scope: string };
export type DebugPause = {
  id: number;
  reason: string;
  frames: DebugFrame[];
  hidden: number;
  locals?: { index: number; entries: LocalVariable[]; limited: boolean };
};
export type DebugState = DebugIdentity & {
  status: 'connecting' | 'attached' | 'paused' | 'disconnected';
  breakpoints: Breakpoint[];
  stops: { id: number; top?: DebugFrame; reason: string }[];
  started: boolean;
  pause?: DebugPause;
  notice?: string;
  limited?: boolean;
};
export interface DebugBridge {
  request(req: DebugRequest): Promise<void>;
  onChange(fn: (state: DebugState) => void): () => void;
}

// Node prints a fresh inspector UUID on startup. Accept an exact endpoint,
// never discover services, resolve host names or follow arbitrary URLs.
export function localInspector(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 80 || /\s/.test(url)) return false;
  const port = /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.exec(
    url,
  )?.[1];
  return !!port && +port >= 1024 && +port <= 65535;
}

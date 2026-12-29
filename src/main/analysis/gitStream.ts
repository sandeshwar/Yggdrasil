import { spawn } from 'node:child_process';
import { Worker, workerData } from 'node:worker_threads';
import { URL } from 'node:url';

type Command = { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number };
type Request = { args: string[]; options: Command; state: Int32Array; bytes: Uint8Array };

// Only oversized inventories need this bridge. The workspace worker's Git
// API is synchronous, but spawnSync cannot consume stdout incrementally.
// Pass one chunk at a time, without writing checkout paths to temporary files.
const ready = 0,
  done = -1,
  failed = -2,
  timedOut = -3,
  cancelled = -4;

function produce({ args, options, state, bytes }: Request) {
  const end = Date.now() + options.timeout;
  const child = spawn('git', args, {
    ...options,
    stdio: ['ignore', 'pipe', 'ignore'],
    killSignal: 'SIGKILL',
  });
  let interrupted = false;
  function signal(value: number) {
    if (Atomics.compareExchange(state, 0, ready, value) !== ready) return false;
    Atomics.notify(state, 0);
    return true;
  }
  child.stdout.on('data', (chunk: Buffer) => {
    for (let start = 0; start < chunk.length; start += bytes.length) {
      const part = chunk.subarray(start, start + bytes.length);
      bytes.set(part);
      if (
        !signal(part.length) ||
        Atomics.wait(state, 0, part.length, end - Date.now()) === 'timed-out' ||
        Atomics.load(state, 0) === cancelled
      ) {
        interrupted = true;
        child.stdout.destroy();
        child.kill('SIGKILL');
        return;
      }
    }
  });
  child.on('error', () => signal(failed));
  child.on('close', (code) => signal(interrupted || child.killed ? timedOut : code === 0 ? done : failed));
}

if (workerData?.gitInventory) produce(workerData.gitInventory);

export function streamGit(args: string[], options: Command, consume: (chunk: Buffer) => void) {
  const state = new Int32Array(new SharedArrayBuffer(4));
  const bytes = Buffer.from(new SharedArrayBuffer(64 * 1024));
  const end = Date.now() + options.timeout + 1000;
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { gitInventory: { args, options, state, bytes } },
    execArgv: [],
  });
  // An early startup failure cannot deliver events until the caller wakes.
  // The bounded wait below also covers a worker that never starts.
  worker.on('error', () => {});
  try {
    for (;;) {
      if (Atomics.wait(state, 0, ready, end - Date.now()) === 'timed-out') return 'timeout';
      const size = Atomics.load(state, 0);
      if (size === done) return 'complete';
      if (size === timedOut) return 'timeout';
      if (size <= 0) return 'failed';
      consume(bytes.subarray(0, size));
      Atomics.store(state, 0, ready);
      Atomics.notify(state, 0);
    }
  } finally {
    Atomics.store(state, 0, cancelled);
    Atomics.notify(state, 0);
  }
}

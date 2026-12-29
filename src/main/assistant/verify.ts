import { Worker } from 'node:worker_threads';
import {
  probeLimit,
  verificationFileLimit,
  type VerificationFile,
  type VerificationResult,
} from '../../shared/verification.js';

export interface VerificationInput {
  files: VerificationFile[];
  probe: string;
  packages: Record<string, string>;
  baselineTargets?: string[];
}

function validName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= 4096 &&
    !/[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) &&
    name.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}
export function validateInput({ files, probe, packages, baselineTargets }: VerificationInput) {
  if (typeof probe !== 'string' || probe.length > probeLimit || probe.includes('\0'))
    throw new Error('Use a verification probe of up to 8,000 characters.');
  if (!Array.isArray(files) || !files.length || files.length > verificationFileLimit)
    throw new Error('Verification requires 1 to 12 source files.');
  let baseline = 0,
    candidate = 0;
  const paths = new Set<string>();
  for (const file of files) {
    if (
      !file ||
      !validName(file.path) ||
      paths.has(file.path) ||
      typeof file.before !== 'string' ||
      typeof file.after !== 'string'
    )
      throw new Error('Invalid or duplicate verification file.');
    paths.add(file.path);
    baseline += Buffer.byteLength(file.before);
    candidate += Buffer.byteLength(file.after);
    if (Math.max(baseline, candidate) > 1024 * 1024)
      throw new Error('Verification accepts up to 1 MiB of source per version.');
  }
  for (const { relativeImports } of files) {
    if (relativeImports === undefined) continue;
    if (!(relativeImports instanceof Map) || relativeImports.size > 500)
      throw new Error('Invalid relative imports.');
    for (const [specifier, target] of relativeImports)
      if (typeof specifier !== 'string' || specifier.length > 2048 || !paths.has(target))
        throw new Error('Invalid relative import.');
  }
  if (
    baselineTargets &&
    (!Array.isArray(baselineTargets) ||
      !baselineTargets.length ||
      !baselineTargets.every((path) => paths.has(path)) ||
      !probe.trim() ||
      files.some((file) => file.before !== file.after))
  )
    throw new Error('Reproduce the issue against unchanged sources.');
  if (!baselineTargets && !files.some((file) => file.before !== file.after))
    throw new Error('Nothing changed in this proposal.');
  if (
    !packages ||
    typeof packages !== 'object' ||
    Array.isArray(packages) ||
    Object.keys(packages).length > 64 ||
    Object.entries(packages).some(([name, target]) => !validName(name) || !validName(target))
  )
    throw new Error('Invalid package mapping.');
}

// Keep transpilation and the WASM guest outside the UI process. The worker has
// a second wall-clock deadline independent of QuickJS's interrupt handler.
export async function verify(
  files: VerificationFile[],
  probe: string,
  signal?: AbortSignal,
  packages: Record<string, string> = {},
): Promise<VerificationResult> {
  return runWorker({ files, probe, packages }, signal);
}

// A preflight runs the user's assertion before the first network request. A
// single version can never authorize an edit, even if its assertion passes.
export async function baseline(
  files: VerificationFile[],
  probe: string,
  signal: AbortSignal,
  packages: Record<string, string>,
  baselineTargets: string[],
) {
  return (await runWorker({ files, probe, packages, baselineTargets }, signal)).before;
}

async function runWorker(input: VerificationInput, signal?: AbortSignal): Promise<VerificationResult> {
  validateInput(input);
  if (signal?.aborted) throw new Error('Verification cancelled.');
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./verifyWorker.js', import.meta.url), {
      env: {},
      execArgv: [],
      workerData: input,
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24, stackSizeMb: 4 },
    });
    const timer = setTimeout(() => finish('Verification timed out.'), 12000);
    const cancel = () => finish('Verification cancelled.');
    let done = false;
    function finish(error?: string, result?: VerificationResult) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      void worker.terminate();
      if (result) resolve(result);
      else reject(new Error(error || 'Verification failed.'));
    }
    signal?.addEventListener('abort', cancel, { once: true });
    worker.once('message', (result: VerificationResult) => finish(undefined, result));
    worker.once('error', () => finish('The isolated worker could not verify this proposal.'));
    worker.once('exit', () => finish('The isolated worker stopped before returning results.'));
  });
}

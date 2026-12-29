import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PAGE_SIZE, type Entry } from '../../shared/platform.js';
import {
  projectExclusions,
  suites,
  type Suite,
  type ProjectChecks,
  type ProjectRun,
} from '../../shared/projectChecks.js';
import type { Session } from '../session.js';
import { pinRevision } from './snapshot.js';
import type { Change } from './edits.js';

const fileLimit = 4000;
const lineLimit = 50000;
const sizeLimit = 16 * 1024 * 1024;
const outputLimit = 32000;

function sensitiveName(name: string) {
  // Preserve conservative matching for accessToken, token-cache and similar
  // names, without confusing tokenizer code with stored credentials.
  const rest = name.replace(/tokeni[sz](?:ers?|ed?|ing|ations?)(?=$|[^a-z0-9])/gi, '');
  return /(?:credentials?|secrets?|private[-_]?key|tokens?|passwords?|service[-_]?account)/i.test(rest);
}

export function eligible(path: string) {
  // Keep the test snapshot narrow. Hidden directories, common credential
  // names, generated dependencies and non-source assets stay out.
  return (
    path.length <= 4096 &&
    !/[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path) &&
    path
      .split('/')
      .every((name) => name && !name.startsWith('.') && name !== 'node_modules' && !sensitiveName(name)) &&
    /\.(?:[cm]?[jt]sx?|json)$/i.test(path)
  );
}

type SnapshotChange = Pick<Change, 'file' | 'before' | 'after'>;
type Version = [string, string][];
// Ask the existing worker for indexed, stamp-checked text. Neither test
// containers nor the model can name paths or request additional files.
function pinProject(session: Session) {
  return pinRevision(
    session,
    undefined,
    'The project index changed. Review the proposal and retry the project check.',
  );
}
export async function projectSnapshot(
  session: Session,
  changes: SnapshotChange[],
  signal: AbortSignal,
  checkRevision = pinProject(session),
) {
  const folders = [''];
  const before: Version = [],
    after: Version = [];
  const pending = new Map(changes.map((change) => [change.file, change]));
  let total = 0,
    excluded = 0,
    entries = 0,
    reads = 0;
  for (const dir of folders) {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      signal.throwIfAborted();
      const page = (await session.query({ type: 'list', dir, offset })) as Entry[];
      checkRevision();
      for (const { directory, path } of page) {
        if (++entries > 12000) throw new Error('Open a smaller project for container checks.');
        if (!eligible(directory ? path + '/file.js' : path)) {
          excluded++;
          continue;
        }
        if (directory) {
          folders.push(path);
          continue;
        }
        const lines: string[] = [];
        for (;;) {
          signal.throwIfAborted();
          if (++reads > 12000) throw new Error('Too many source pages. Open a smaller project.');
          const part = (await session.query({
            type: 'source',
            path,
            start: lines.length + 1,
            count: 500,
          })) as string[];
          checkRevision();
          lines.push(...part);
          if (lines.length > lineLimit) throw new Error('A project file exceeds 50,000 lines.');
          if (part.length < 500) break;
        }
        const original = lines.join('\n');
        const change = pending.get(path);
        if (change && change.before.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') !== original)
          throw new Error('Stale project snapshot. Refresh and try again.');
        const candidate = change ? change.after.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') : original;
        if (change && candidate.split('\n', lineLimit + 1).length > lineLimit)
          throw new Error('A project file exceeds 50,000 lines.');
        total += Math.max(Buffer.byteLength(original), Buffer.byteLength(candidate));
        if (total > sizeLimit || before.length >= fileLimit)
          throw new Error('Project checks support 4,000 files and 16 MiB of source.');
        before.push([path, original]);
        after.push([path, candidate]);
        pending.delete(path);
      }
      if (page.length < PAGE_SIZE) break;
    }
  }
  if (pending.size) throw new Error('One of the changed files cannot be included in the container snapshot.');
  await session.checkGeneration?.();
  checkRevision();
  return { before, after, excluded };
}

// Only this literal bootstrap and a fixed program/argument tuple run in the
// container. Project text is JSON streamed over stdin, never a CLI argument.
const bootstrap = `
const fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process');
const files=JSON.parse(fs.readFileSync(0,'utf8'));
process.chdir('/workspace');
for(const [file,source] of files){
  if(!path.resolve(file).startsWith('/workspace/')) process.exit(120);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,source,{flag:'wx'});
}
if(fs.existsSync('/opt/yggdrasil/node_modules')) fs.symlinkSync('/opt/yggdrasil/node_modules','node_modules');
const [command,...args]=process.argv.slice(1);
const result=cp.spawnSync(command,args,{stdio:['ignore','inherit','inherit'],timeout:45000,killSignal:'SIGKILL'});
process.exit(result.status??120);
`;

export function containerArgs(image: string, name: string, suite: Suite) {
  return [
    'run',
    '--name',
    name,
    '--rm',
    '--pull',
    'never',
    '--network',
    'none',
    '--read-only',
    '--user',
    '65534:65534',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    '96',
    '--memory',
    '512m',
    '--memory-swap',
    '512m',
    '--cpus',
    '1',
    '--log-driver',
    'none',
    '--stop-timeout',
    '1',
    '--workdir',
    '/',
    '--tmpfs',
    '/workspace:rw,noexec,nosuid,nodev,mode=1777,size=96m,nr_inodes=32000',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,nodev,mode=1777,size=64m,nr_inodes=16000',
    '--env',
    'HOME=/tmp',
    '--env',
    'CI=1',
    '--env',
    'npm_config_offline=true',
    '--interactive',
    '--entrypoint',
    'node',
    image,
    '-e',
    bootstrap,
    ...suites[suite].split(' '),
  ];
}

function docker(
  binary: string,
  config: string,
  args: string[],
  deadline: number,
  signal?: AbortSignal,
  source?: Version,
): Promise<ProjectRun> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['--host', 'unix:///var/run/docker.sock', '--config', config, ...args], {
      cwd: config,
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: config },
      stdio: 'pipe',
    });
    const chunks: Buffer[] = [];
    let size = 0,
      stopped = false;
    const stop = () => {
      stopped = true;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(stop, deadline);
    signal?.addEventListener('abort', stop, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    };
    const capture = (buf: Buffer) => {
      if (size < outputLimit) chunks.push(buf.subarray(0, outputLimit - size));
      size += buf.length;
      if (size > 4 * 1024 * 1024) stop();
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.on('error', () => {
      cleanup();
      reject(new Error('Could not start the local Docker CLI.'));
    });
    child.once('close', (code) => {
      cleanup();
      if (stopped || signal?.aborted || code === null) {
        reject(new Error('Project check cancelled, timed out or exceeded the log limit.'));
        return;
      }
      const output = Buffer.concat(chunks)
        .toString()
        .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '');
      resolve({ status: code === 0 ? 'passed' : 'failed', code, output, truncated: size > outputLimit });
    });
    child.stdin.on('error', () => {
      /* Early container termination is reported by its exit code. */
    });
    child.stdin.end(source ? JSON.stringify(source) : undefined);
  });
}

export async function projectChecks(
  session: Session,
  changes: SnapshotChange[],
  image: string,
  suite: Suite,
  signal: AbortSignal,
  confirm: (detail: string) => Promise<boolean>,
): Promise<ProjectChecks | null> {
  if (
    typeof suite !== 'string' ||
    !Object.prototype.hasOwnProperty.call(suites, suite) ||
    typeof image !== 'string' ||
    !/^[a-z0-9][a-z0-9._/-]{0,170}(?::[A-Za-z0-9_.-]{1,70})?$/.test(image)
  )
    throw new Error('Choose a local Docker image and a supported test command.');
  if (process.platform !== 'linux' && process.platform !== 'darwin')
    throw new Error('Project checks require a local Unix Docker socket on Linux or macOS.');
  const binary = ['/usr/local/bin/docker', '/usr/bin/docker', '/opt/homebrew/bin/docker'].find((p) =>
    existsSync(p),
  );
  if (!binary || !existsSync('/var/run/docker.sock'))
    throw new Error('Start a local Docker daemon and install the Docker CLI.');
  const checkRevision = pinProject(session);
  const { before, after, excluded } = await projectSnapshot(session, changes, signal, checkRevision);
  signal.throwIfAborted();
  const config = await mkdtemp(join(tmpdir(), 'auri-docker-'));
  try {
    // Inspect locally and pin the immutable image before asking for consent.
    const info = await docker(
      binary,
      config,
      [
        'image',
        'inspect',
        '--format',
        '{{.Id}} {{.Os}} {{if index .Config "Volumes"}}1{{else}}0{{end}}',
        image,
      ],
      6000,
      signal,
    );
    const id = info.output.trim().match(/^(sha256:[0-9a-f]{64}) linux 0$/)?.[1];
    if (info.code !== 0 || !id)
      throw new Error(
        'Choose an installed Linux image with Node and no declared volumes. Docker will never pull an image.',
      );
    const detail = [
      image + ' · ' + id,
      'Run ' + suites[suite] + ' twice, on the original and proposed code.',
      'Each container receives ' +
        before.length +
        ' indexed JS, TS and JSON files from the current project. Tests may read these files and print sensitive data. Use trusted images and projects only.',
      ...(excluded ? [projectExclusions(excluded)] : []),
      'No host mounts or external network. Logs stay local. No edits will be saved.',
    ].join('\n\n');
    checkRevision();
    if (!(await confirm(detail))) return null;
    const run = async (source: Version) => {
      await session.checkGeneration?.();
      checkRevision();
      signal.throwIfAborted();
      const name = 'auri-' + randomUUID();
      try {
        return await docker(binary, config, containerArgs(id, name, suite), 55000, signal, source);
      } catch (error) {
        // --rm handles normal exit. An interrupted client can leave the
        // daemon-side job alive, so remove only the unique job we started.
        await docker(binary, config, ['rm', '--force', name], 5000).catch(() => {});
        throw error;
      }
    };
    const original = await run(before);
    const proposed = await run(after);
    await session.checkGeneration?.();
    checkRevision();
    return { image: id, suite, count: before.length, excluded, before: original, after: proposed };
  } finally {
    await rm(config, { recursive: true, force: true });
  }
}

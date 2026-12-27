// Local release verification. No URLs, process launch, installation or network access.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import metadata from '../package.json' with { type: 'json' };

const limit = 2 ** 31;
const host = { version: metadata.version, platform: process.platform, arch: process.arch };
const digest = () => createHash('sha256');

function versionParts(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/.test(value))
    throw new Error('Use a stable major.minor.patch version.');
  return value.split('.').map(Number);
}

export function artifactName({ version, platform, arch }) {
  versionParts(version);
  if (!['win32', 'darwin', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch))
    throw new Error('Unsupported release platform or architecture.');
  const suffix = { win32: 'zip', darwin: 'dmg', linux: 'tar.gz' }[platform];
  return 'Yggdrasil-' + version + '-' + platform + '-' + arch + '.' + suffix;
}

// Hash artifacts from the same file descriptor we inspect. Manifests, signatures
// and public keys have small, independent read limits.
async function read(file, max, hashOnly = false) {
  const before = await lstat(file);
  if (!before.isFile() || !before.size || before.size > max) throw new Error('Invalid release file.');
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size !== before.size || stat.dev !== before.dev || stat.ino !== before.ino)
      throw new Error('Release file changed during verification.');
    const hash = digest();
    const buffer = Buffer.alloc(hashOnly ? Math.min(1024 * 1024, stat.size) : stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const start = hashOnly ? 0 : offset;
      const { bytesRead } = await fd.read(buffer, start, Math.min(buffer.length, stat.size - offset), offset);
      if (!bytesRead) throw new Error('Truncated release file.');
      if (hashOnly) hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const after = await fd.stat();
    if (stat.ctimeMs !== after.ctimeMs || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs)
      throw new Error('Release file changed during verification.');
    return hashOnly ? { bytes: offset, sha256: hash.digest('hex') } : buffer;
  } finally {
    await fd.close();
  }
}

export async function describe(folder, revision, target = host) {
  const artifact = artifactName(target);
  if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid revision.');
  const { version, platform, arch } = target;
  const { bytes, sha256 } = await read(join(folder, artifact), limit, true);
  return { schema: 1, product: 'Yggdrasil', version, platform, arch, revision, artifact, bytes, sha256 };
}

export function policy(manifest, local, rollback) {
  if (
    !manifest ||
    manifest.schema !== 1 ||
    manifest.product !== 'Yggdrasil' ||
    manifest.platform !== local.platform ||
    manifest.arch !== local.arch ||
    manifest.artifact !== artifactName(manifest) ||
    !Number.isSafeInteger(manifest.bytes) ||
    manifest.bytes < 1 ||
    manifest.bytes > limit ||
    typeof manifest.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
    typeof manifest.revision !== 'string' ||
    !/^[a-f0-9]{40}$/.test(manifest.revision) ||
    Object.keys(manifest).length !== 9
  )
    throw new Error('Release identity, platform or metadata mismatch.');
  const from = versionParts(local.version);
  const delta =
    versionParts(manifest.version)
      .map((v, i) => v - from[i])
      .find((n) => n !== 0) ?? 0;
  if (rollback !== undefined) {
    if (delta >= 0 || rollback !== manifest.version)
      throw new Error('Specify the exact older version for rollback.');
    return 'rollback';
  }
  if (delta < 0) throw new Error('Downgrade refused. Use rollback to verify an approved older version.');
  return delta ? 'update available' : 'same version';
}

export async function inspect(manifestFile, publicFile, { local = host, checkOnly = false, rollback } = {}) {
  const folder = await realpath(dirname(manifestFile));
  if (dirname(await realpath(publicFile)) === folder)
    throw new Error('Use a trusted public key stored separately from the download.');
  const pem = await read(publicFile, 4096);
  if (!pem.toString('utf8').startsWith('-----BEGIN PUBLIC KEY-----'))
    throw new Error('Expected a public key.');
  const key = createPublicKey(pem);
  const raw = await read(manifestFile, 4096);
  const signature = await read(manifestFile + '.sig', 64);
  if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, raw, key, signature))
    throw new Error('Untrusted release manifest.');
  const manifest = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(raw));
  const action = policy(manifest, local, rollback);
  if (!checkOnly) {
    const data = await read(join(folder, manifest.artifact), limit, true);
    if (data.bytes !== manifest.bytes || data.sha256 !== manifest.sha256)
      throw new Error('Artifact failed SHA-256 or size verification.');
  }
  return { action, installed: local.version, manifest, artifactVerified: !checkOnly };
}

async function stamp() {
  const env = process.env;
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.GITHUB_REF_PROTECTED !== 'true' ||
    env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    env.GITHUB_REF !== 'refs/heads/main' ||
    env.GITHUB_REPOSITORY !== 'sandeshwar/Yggdrasil'
  )
    throw new Error('Use the protected release workflow.');
  const folder = resolve('release', 'verified');
  const details = await describe(folder, env.GITHUB_SHA);
  const privateKey = createPrivateKey(env.RELEASE_PRIVATE_KEY);
  const publicKey = createPublicKey(privateKey);
  const fingerprint = digest()
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  if (privateKey.asymmetricKeyType !== 'ed25519' || fingerprint !== env.RELEASE_PUBLIC_SHA256)
    throw new Error('Unexpected release key.');
  const raw = Buffer.from(JSON.stringify(details, null, 2) + '\n');
  const signature = sign(null, raw, privateKey);
  if (!verify(null, raw, publicKey, signature)) throw new Error('Signature self-check failed.');
  const file = join(folder, 'manifest.json');
  await writeFile(file, raw, { flag: 'wx' });
  await writeFile(file + '.sig', signature, { flag: 'wx' });
  console.log(details.sha256, details.artifact);
}

async function main([command, ...args]) {
  if (command === 'name' && !args.length) return console.log(artifactName(host));
  if (command === 'stamp' && !args.length) return stamp();
  if (!['check', 'verify', 'rollback'].includes(command) || args.length !== (command === 'rollback' ? 3 : 2))
    throw new Error(
      'Usage: node scripts/release.mjs check|verify|rollback manifest.json trusted-key.pem [rollback-version]',
    );
  const result = await inspect(args[0], args[1], { checkOnly: command === 'check', rollback: args[2] });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

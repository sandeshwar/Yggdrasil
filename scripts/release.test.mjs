import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, writeFile, mkdir, readFile, rm, truncate, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactName, describe, inspect, policy } from './release.mjs';

const target = { version: '0.10.0', platform: 'linux', arch: 'x64' };
const local = { ...target, version: '0.9.8' };
const revision = 'd'.repeat(40);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-manifest-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const folder = join(root, 'incoming');
  await mkdir(folder);
  const key = join(root, 'trusted.pem');
  // Test-only disposable keys and synthetic data. No release material or credentials.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  await writeFile(key, publicKey.export({ type: 'spki', format: 'pem' }));
  const payload = Buffer.alloc(1024 * 1024 + 72, 'x');
  const file = join(folder, artifactName(target));
  await writeFile(file, payload);
  const data = await describe(folder, revision, target);
  const manifest = join(folder, 'manifest.json');
  const body = Buffer.from(JSON.stringify(data));
  await writeFile(manifest, body);
  await writeFile(manifest + '.sig', sign(null, body, privateKey));
  return { root, folder, key, file, manifest, data, payload };
}

test('verifies an independently trusted manifest and the full streamed artifact', async (t) => {
  const { manifest, key, data, payload, file } = await fixture(t);
  const result = await inspect(manifest, key, { local });
  assert.equal(result.action, 'update available');
  assert.equal(result.artifactVerified, true);
  assert.equal(data.sha256, createHash('sha256').update(payload).digest('hex'));
  assert.equal(data.bytes, payload.length);
  await rm(file);
  const status = await inspect(manifest, key, { local, checkOnly: true });
  assert.equal(status.artifactVerified, false);
  await assert.rejects(inspect(manifest, key, { local }));
});

test('rejects forged manifests, other keys, malformed signatures, appended bytes and oversized files', async (t) => {
  const { manifest, key, folder, file, data, payload } = await fixture(t);
  const other = await fixture(t);
  await assert.rejects(inspect(manifest, other.key, { local }), /Untrusted/);
  const sibling = join(folder, 'key.pem');
  await writeFile(sibling, await readFile(key));
  await assert.rejects(inspect(manifest, sibling, { local }), /separately/);
  payload[payload.length - 1] = 0;
  await writeFile(file, payload);
  await assert.rejects(inspect(manifest, key, { local }), /SHA-256/);
  await truncate(file, payload.length - 1);
  await assert.rejects(inspect(manifest, key, { local }), /verification/);
  await writeFile(manifest, JSON.stringify({ ...data, artifact: '../other' }));
  await assert.rejects(inspect(manifest, key, { local, checkOnly: true }), /Untrusted/);
  await writeFile(manifest + '.sig', 'truncated');
  await assert.rejects(inspect(manifest, key, { local }), /Untrusted/);
  await writeFile(manifest, Buffer.alloc(4097));
  await assert.rejects(inspect(manifest, key, { local }), /Invalid release file/);
});

test('rejects invalid platform, metadata, paths, release versions and unexpected URLs', async (t) => {
  const { data, folder } = await fixture(t);
  for (const patch of [
    { platform: 'darwin' },
    { arch: 'arm64' },
    { product: 'other' },
    { schema: 2 },
    { revision: 'HEAD' },
    { artifact: '../build.tar.gz' },
    { bytes: -1 },
    { sha256: 'a' },
    { url: 'https://example.invalid' },
  ]) {
    assert.throws(() => policy({ ...data, ...patch }, target));
  }
  for (const version of ['01.0.0', '1.0.0-beta', '1.0.0+build', '0.2', '../../secret', '0.0.12345678', 2]) {
    assert.throws(() => artifactName({ ...target, version }));
  }
  await assert.rejects(describe(folder, 'latest', target));
  assert.equal(artifactName({ ...target, platform: 'win32' }), 'Yggdrasil-0.10.0-win32-x64.zip');
  assert.equal(
    artifactName({ ...target, platform: 'darwin', arch: 'arm64' }),
    'Yggdrasil-0.10.0-darwin-arm64.dmg',
  );
});

test('allows rollback only for an explicitly named, older, verified archive', async (t) => {
  const { manifest, key } = await fixture(t);
  const newer = { ...local, version: '1.0.0' };
  assert.equal((await inspect(manifest, key, { local: target })).action, 'same version');
  await assert.rejects(inspect(manifest, key, { local: newer }), /Downgrade/);
  await assert.rejects(inspect(manifest, key, { local: newer, rollback: '0.2.0' }), /exact older/);
  await assert.rejects(inspect(manifest, key, { local, rollback: '0.10.0' }), /exact older/);
  const result = await inspect(manifest, key, { local: newer, rollback: '0.10.0' });
  assert.equal(result.action, 'rollback');
  assert.equal(result.artifactVerified, true);
});

test('refuses redirected and nonregular archives', async (t) => {
  const { manifest, key, root, file, payload } = await fixture(t);
  const redirected = join(root, 'elsewhere');
  await rm(file);
  if (process.platform === 'win32') {
    await mkdir(redirected);
    await symlink(redirected, file, 'junction');
  } else {
    await writeFile(redirected, payload);
    await symlink(redirected, file);
  }
  await assert.rejects(inspect(manifest, key, { local }), /Invalid release file/);
});

import {
  flipFuses,
  getCurrentFuseWire,
  FuseVersion,
  FuseState,
  FuseV1Options as Fuse,
} from '@electron/fuses';
import { packager } from '@electron/packager';
import { cp, mkdtemp, rm, writeFile, lstat, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readDemo } from './demo.mjs';
import { noticeFile, dependencyNotices } from './notices.mjs';
import metadata from '../package.json' with { type: 'json' };
import electron from 'electron/package.json' with { type: 'json' };
import checksums from 'electron/checksums.json' with { type: 'json' };

// Build from a private staging directory. Never copy the checkout, .git or local indexes.
const dir = await mkdtemp(join(tmpdir(), 'yggdrasil-package-'));
try {
  const { name, productName, version, main, type } = metadata;
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, productName, version, main, type }));
  for (const item of [
    'dist',
    'dist-electron',
    'node_modules/ignore',
    'node_modules/jose',
    'node_modules/semver',
    'node_modules/ws',
    'node_modules/mini-semantic-search',
    'node_modules/@lezer/common',
    'node_modules/@lezer/cpp',
    'node_modules/@lezer/go',
    'node_modules/@lezer/highlight',
    'node_modules/@lezer/java',
    'node_modules/@lezer/lr',
    'node_modules/@lezer/php',
    'node_modules/@lezer/python',
    'node_modules/@lezer/rust',
    'node_modules/typescript',
    'node_modules/quickjs-emscripten-core',
    'node_modules/@jitl/quickjs-ffi-types',
    'node_modules/@jitl/quickjs-wasmfile-release-sync',
    'node_modules/diff',
  ]) {
    await cp(item, join(dir, item), {
      recursive: true,
      filter: async (file) => {
        const info = await lstat(file);
        if (info.isSymbolicLink()) throw new Error('Unexpected symlink ' + file);
        return info.isDirectory() || info.isFile();
      },
    });
  }
  for (const [name, source] of readDemo()) {
    const target = join(dir, 'demo-project', name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, source);
  }
  const notices = await readFile(join(dir, 'dist', noticeFile), 'utf8');
  if (notices !== (await dependencyNotices()))
    throw new Error('Stale dependency notices. Rebuild the renderer.');
  const paths = await packager({
    dir,
    name: productName,
    appBundleId: 'dev.yggdrasil.desktop',
    out: process.argv.includes('--test-driver') ? 'release/qa' : 'release',
    prune: false,
    overwrite: true,
    asar: false,
    electronVersion: electron.version,
    download: { cacheRoot: process.env.electron_config_cache, checksums },
  });
  // Leave the development runtime untouched. Playwright needs the main
  // process inspector only in an explicitly isolated test package.
  const testing = process.argv.includes('--test-driver');
  const locked = [Fuse.RunAsNode, Fuse.EnableNodeOptionsEnvironmentVariable];
  if (!testing) locked.push(Fuse.EnableNodeCliInspectArguments);
  for (const out of paths) {
    const file = join(
      out,
      productName + (process.platform === 'win32' ? '.exe' : process.platform === 'darwin' ? '.app' : ''),
    );
    await flipFuses(file, {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: process.platform === 'darwin',
      ...Object.fromEntries(locked.map((key) => [key, false])),
    });
    const wire = await getCurrentFuseWire(file);
    for (const key of locked)
      if (wire[key] !== FuseState.DISABLE) throw new Error('Package failed verification of ' + Fuse[key]);
    console.log('Disabled and verified', locked.map((key) => Fuse[key]).join(', '));
  }
  console.log(testing ? 'Test package only. Inspector enabled.' : 'Packaged', paths);
} finally {
  await rm(dir, { recursive: true, force: true });
}

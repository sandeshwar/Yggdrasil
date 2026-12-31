// Stage only what the command line and MCP server load, then pack it. The
// result installs without Electron, the renderer or a clone of this repository.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!existsSync(new URL('../dist-electron/main/main/languages/index.js', import.meta.url)))
  throw new Error('Run npm run build:main first.');
const { analyze } = await import('../dist-electron/main/main/languages/index.js');

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFileSync(join(root, file), 'utf8');
const metadata = JSON.parse(read('package.json'));
const { packages } = JSON.parse(read('package-lock.json'));

const files = new Set();
const external = new Set();
const queue = ['scripts/ygg.mjs'];
while (queue.length) {
  const file = queue.pop();
  if (files.has(file)) continue;
  if (!existsSync(join(root, file))) throw new Error('Missing ' + file);
  files.add(file);
  if (!/\.m?js$/.test(file)) continue;
  const source = read(file);
  const names = analyze(file, source).imports.map((item) => item.specifier);
  for (const [, data] of source.matchAll(/new URL\('(\.[^']+\.wasm)', import\.meta\.url\)/g))
    names.push(data);
  for (const name of names) {
    if (name.startsWith('.')) queue.push(posix.join(posix.dirname(file), name));
    else if (!isBuiltin(name)) external.add(name.split('/', name.startsWith('@') ? 2 : 1).join('/'));
  }
}
if (external.has('electron')) throw new Error('The command line must not load Electron.');

const out = join(root, 'release', 'cli');
const stage = join(out, 'package');
rmSync(out, { recursive: true, force: true });
for (const file of files) {
  if (file === 'package.json') continue;
  mkdirSync(dirname(join(stage, file)), { recursive: true });
  cpSync(join(root, file), join(stage, file));
}
if (existsSync(join(root, 'LICENSE'))) cpSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
cpSync(join(root, 'docs', 'install.md'), join(stage, 'README.md'));
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify(
    {
      name: 'yggdrasil-cli',
      version: metadata.version,
      description: 'Impact analysis and code search for developers and coding agents',
      license: metadata.license,
      type: 'module',
      // Remove this line, and check that the name is free, before publishing.
      private: true,
      bin: { ygg: 'scripts/ygg.mjs' },
      engines: metadata.engines,
      dependencies: Object.fromEntries(
        [...external].sort().map((name) => [name, packages['node_modules/' + name].version]),
      ),
    },
    null,
    2,
  ) + '\n',
);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const [packed] = JSON.parse(
  execFileSync(npm, ['pack', '--json', '--pack-destination', out], {
    cwd: stage,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  }),
);
console.log(join(out, packed.filename));
console.log(
  files.size +
    ' files, ' +
    Math.round(packed.size / 1024) +
    ' KiB. Depends on ' +
    [...external].sort().join(', '),
);

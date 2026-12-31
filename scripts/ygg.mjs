#!/usr/bin/env node
// The installed command. It works on the current folder, so people and agents
// don't need the location of this package or an absolute workspace path.
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 12)) {
  console.error('Yggdrasil needs Node 24.12 or later. This is ' + process.version + '.');
  process.exit(1);
}

const args = process.argv.slice(2);
let root = process.cwd();
const at = args.findIndex((arg) => arg === '--root' || arg.startsWith('--root='));
if (at >= 0) {
  const [, inline] = args[at].split(/=(.*)/s);
  const value = inline ?? args[at + 1];
  if (!value) {
    console.error('Pass a folder after --root.');
    process.exit(1);
  }
  root = resolve(value);
  args.splice(at, inline === undefined ? 2 : 1);
}

const clients = {
  claude: { file: '.mcp.json', key: 'mcpServers', args: [] },
  cursor: { file: '.cursor/mcp.json', key: 'mcpServers', args: ['--root', '${workspaceFolder}'] },
  vscode: { file: '.vscode/mcp.json', key: 'servers', args: ['--root', '${workspaceFolder}'], type: 'stdio' },
};

/** A shared config should not hold a path from this computer if it can be avoided. */
function command() {
  const names = process.platform === 'win32' ? ['ygg.cmd'] : ['ygg'];
  for (const dir of (process.env.PATH ?? '').split(delimiter))
    // npx adds a temporary folder that is gone when the agent starts.
    if (dir && !/[\\/]_npx[\\/]/.test(dir) && !dir.includes('node_modules'))
      for (const name of names) {
        try {
          accessSync(join(dir, name), constants.X_OK);
          return { command: 'ygg', args: [] };
        } catch {
          // Keep looking.
        }
      }
  return { command: process.execPath, args: [fileURLToPath(import.meta.url)] };
}

function init(options) {
  const source = options.includes('--source');
  const names = options.filter((option) => option !== '--source');
  const [name = 'claude'] = names;
  const client = Object.prototype.hasOwnProperty.call(clients, name) ? clients[name] : undefined;
  if (!client || names.length > 1) throw new Error('Choose claude, cursor or vscode.');
  const file = join(root, client.file);
  let config = {};
  if (existsSync(file)) {
    try {
      config = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new Error(client.file + ' is not plain JSON. Add the server by hand.');
    }
  }
  const servers = config[client.key] ?? {};
  if (servers.yggdrasil) {
    console.log(client.file + ' already has a yggdrasil server. Nothing changed.');
    return;
  }
  const run = command();
  const flags = ['--git', ...(source ? ['--source'] : [])];
  const server = {
    ...(client.type ? { type: client.type } : {}),
    command: run.command,
    args: [...run.args, 'mcp', ...client.args, ...flags],
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ ...config, [client.key]: { ...servers, yggdrasil: server } }, null, 2) + '\n',
  );
  console.log('Added yggdrasil to ' + relative(process.cwd(), file) + '. Restart the agent to use it.');
  if (run.command !== 'ygg')
    console.log('The entry uses a path on this computer. Install ygg globally before sharing this file.');
  if (!source)
    console.log('Source text stays private. Run init with --source to allow text search and excerpts.');
}

if (args[0] === 'init') {
  try {
    init(args.slice(1));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else if (args[0] === 'mcp') {
  process.argv = [process.argv[0], process.argv[1], root, ...args.slice(1)];
  await import('./mcp.mjs');
} else {
  const help = !args.length || args[0] === 'help';
  process.argv = [process.argv[0], process.argv[1], root, ...(help ? ['--help'] : args)];
  await import('./yggdrasil.mjs');
}

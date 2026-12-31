#!/usr/bin/env node
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import metadata from '../package.json' with { type: 'json' };

const [root, ...flags] = process.argv.slice(2);
if (!root || !isAbsolute(root) || flags.some((f) => !['--source', '--git'].includes(f))) {
  console.error('Usage: node scripts/mcp.mjs /absolute/checkout [--source] [--git]');
  process.exitCode = 1;
} else {
  try {
    const canonical = realpathSync.native(root);
    if (!statSync(canonical).isDirectory()) throw new Error();
    const { serve } = await import('../dist-electron/main/main/agents/stdio.js');
    await serve(
      canonical,
      { source: flags.includes('--source'), git: flags.includes('--git') },
      metadata.version,
      root,
    );
  } catch {
    console.error('Cannot open agent host. Check Node, the workspace and npm run build:main.');
    process.exitCode = 1;
  }
}

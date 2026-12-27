#!/usr/bin/env node
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { readText, signature } from '../dist-electron/main/main/core/files.js';
import { WorkspaceIndex } from '../dist-electron/main/main/core/index.js';
import { checkBoundaries, parseBoundaries, policyLimit } from '../dist-electron/main/shared/boundaries.js';

const help =
  'Usage: node scripts/boundaries.mjs <workspace> <policy.json>\nExit 0 for no errors, 1 for violations, 2 for incomplete analysis or invalid input.';
function run() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log(help);
    return;
  }
  if (args.length !== 2) throw new Error(help);
  const path = resolve(args[1]);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > policyLimit)
    throw new Error('Choose a regular policy file of up to 64 KiB.');
  const policy = parseBoundaries(
    readText(realpathSync.native(dirname(path)), basename(path), signature(stat)),
  );
  const index = new WorkspaceIndex(args[0], ':memory:');
  try {
    const summary = index.refresh();
    const report = checkBoundaries(
      index.sources(''),
      index.resolvedImports(),
      policy,
      summary.warnings?.length,
    );
    console.log(JSON.stringify(report));
    process.exitCode = report.partial ? 2 : report.errors ? 1 : 0;
  } finally {
    index.close();
  }
}
try {
  run();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Boundary analysis failed.');
  process.exitCode = 2;
}

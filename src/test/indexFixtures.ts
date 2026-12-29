import { File as NodeFile } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceIndex } from '../main/core/index.js';
import { MemoryIndex } from '../renderer/browser/memory.js';

type Project = Record<string, string>;

export function desktopProject(files: Project, check: (index: WorkspaceIndex, root: string) => void) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-index-')));
  const index = new WorkspaceIndex(root, ':memory:');
  try {
    for (const [file, source] of Object.entries(files)) {
      const absolute = path.join(root, file);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, source);
    }
    index.refresh();
    check(index, root);
  } finally {
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export function browserProject(files: Project) {
  return MemoryIndex.build({
    name: 'test',
    skipped: 0,
    files: new Map(
      Object.entries(files).map(([file, source]) => [file, new NodeFile([source], file) as unknown as File]),
    ),
  });
}

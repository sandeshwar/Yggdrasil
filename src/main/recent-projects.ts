import fs from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import type { RecentProject } from '../shared/types.js';

const FILE_NAME = 'recent-projects.json';

async function getFilePath(): Promise<string> {
  await app.whenReady();
  return path.join(app.getPath('userData'), FILE_NAME);
}

export async function getRecentProjects(): Promise<RecentProject[]> {
  try {
    const filePath = await getFilePath();
    const content = await fs.readFile(filePath, 'utf8');
    return JSON.parse(content) as RecentProject[];
  } catch {
    return [];
  }
}

export async function addRecentProject(projectPath: string): Promise<void> {
  const current = await getRecentProjects();
  const next: RecentProject[] = [
    { path: projectPath, lastOpenedAt: new Date().toISOString() },
    ...current.filter((entry) => entry.path !== projectPath)
  ].slice(0, 10);

  const filePath = await getFilePath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(next, null, 2), 'utf8');
}

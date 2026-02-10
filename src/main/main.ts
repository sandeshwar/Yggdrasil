import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeProject } from './analysis.js';
import { addRecentProject, getRecentProjects } from './recent-projects.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !app.isPackaged;

async function createWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, '../../preload/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (isDev) {
    try {
      await win.loadURL('http://localhost:5173');
      win.webContents.openDevTools({ mode: 'detach' });
    } catch {
      await win.loadFile(path.join(__dirname, '../../../dist/index.html'));
      win.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    await win.loadFile(path.join(__dirname, '../../../dist/index.html'));
  }
}

ipcMain.handle('pick-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0] ?? null;
});

ipcMain.handle('analyze-project', async (_event, projectPath: string) => {
  const analyzed = await analyzeProject(projectPath);
  await addRecentProject(projectPath);
  return analyzed;
});

ipcMain.handle('load-demo-project', async () => {
  const demoPath = path.resolve(__dirname, '../../../demo-project');
  return analyzeProject(demoPath);
});

ipcMain.handle('get-recent-projects', async () => getRecentProjects());

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeProject } from './analysis.js';
import { addRecentProject, getRecentProjects } from './recent-projects.js';

// Phase 3 imports
import { analyzeCodeHealth } from './analysis/codeMetrics.js';
import { getGitHistoryForFile, getFileChurn } from './analysis/gitAnalysis.js';

import { createSymbolIndex, findSymbolUsages } from './analysis/symbolSearch.js';
import { exportToMermaid, exportToPlantUML } from './analysis/diagramExport.js';
import { buildCallGraph, findCallChains } from './analysis/callGraph.js';

import type { GraphNodeType } from '../shared/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !app.isPackaged;

// Store current project data for Phase 3 analysis
let currentNodes: GraphNodeType[] = [];
let currentProjectPath = '';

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
  currentProjectPath = projectPath;
  const analyzed = await analyzeProject(projectPath);
  currentNodes = analyzed.nodes;
  await addRecentProject(projectPath);
  return analyzed;
});

ipcMain.handle('load-demo-project', async () => {
  const demoPath = path.resolve(__dirname, '../../../demo-project');
  currentProjectPath = demoPath;
  const analyzed = await analyzeProject(demoPath);
  currentNodes = analyzed.nodes;
  return analyzed;
});

ipcMain.handle('get-recent-projects', async () => getRecentProjects());

// Phase 3: Code Metrics
ipcMain.handle('get-code-metrics', async (_event, filePath: string) => {
  const node = currentNodes.find(n => n.path === filePath);
  if (!node) return null;
  return analyzeCodeHealth(filePath, node.preview || '', node.imports, new Set(node.importedBy));
});

// Phase 3: Git Analysis
ipcMain.handle('get-git-history', async (_event, filePath: string) => {
  // filePath is already relative to project root (from node.path)
  return getGitHistoryForFile(currentProjectPath, filePath);
});

ipcMain.handle('get-file-churn', async (_event, filePath: string) => {
  // filePath is already relative to project root (from node.path)
  return getFileChurn(currentProjectPath, filePath);
});


// Phase 3: Symbol Search
ipcMain.handle('search-symbols', async (_event, query: string, options = {}) => {
  const index = createSymbolIndex();
  index.indexNodes(currentNodes);
  return index.search(query, options);
});

ipcMain.handle('find-symbol-usages', async (_event, symbolName: string) => {
  return findSymbolUsages(currentNodes, symbolName);
});

// Phase 3: Diagram Export
ipcMain.handle('export-to-mermaid', async (_event, options = {}) => {
  return exportToMermaid(currentNodes, options);
});

ipcMain.handle('export-to-plantuml', async (_event, options = {}) => {
  return exportToPlantUML(currentNodes, options);
});

// Phase 3: Call Graph
ipcMain.handle('get-call-graph', async (_event, filePath: string) => {
  const node = currentNodes.find(n => n.path === filePath);
  if (!node) return { nodes: [], edges: [] };
  return buildCallGraph(node.preview || '', filePath);
});

ipcMain.handle('find-call-chains', async (_event, functionName: string) => {
  // Find the node containing this function
  const node = currentNodes.find(n =>
    n.preview && n.preview.includes(functionName)
  );
  if (!node) return [];
  const graph = buildCallGraph(node.preview || '', node.path);
  return findCallChains(graph, functionName);
});



function buildMenu(): void {
  const isMac = process.platform === 'darwin';

  const template: Electron.MenuItemConstructorOptions[] = [
    // Mac-only app menu (Electron / app name)
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' as const },
        { type: 'separator' as const },
        { role: 'services' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const }
      ]
    }] : []),

    // File menu
    {
      label: 'File',
      submenu: [
        {
          label: 'Import',
          submenu: [
            {
              label: 'Local Project…',
              accelerator: 'CmdOrCtrl+O',
              click(_item, focusedWindow) {
                (focusedWindow as BrowserWindow | null)?.webContents.send('menu-action', 'import-local');
              }
            },
            {
              label: 'Default Project',
              click(_item, focusedWindow) {
                (focusedWindow as BrowserWindow | null)?.webContents.send('menu-action', 'import-demo');
              }
            }
          ]
        },
        { type: 'separator' as const },
        isMac ? { role: 'close' as const } : { role: 'quit' as const }
      ]
    },

    // Edit menu
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        ...(isMac ? [
          { role: 'pasteAndMatchStyle' as const },
          { role: 'delete' as const },
          { role: 'selectAll' as const },
        ] : [
          { role: 'delete' as const },
          { type: 'separator' as const },
          { role: 'selectAll' as const }
        ])
      ]
    },

    // View menu
    {
      label: 'View',
      submenu: [
        { role: 'reload' as const },
        { role: 'forceReload' as const },
        { role: 'toggleDevTools' as const },
        { type: 'separator' as const },
        { role: 'resetZoom' as const },
        { role: 'zoomIn' as const },
        { role: 'zoomOut' as const },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const }
      ]
    },

    // Window menu
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' as const },
        { role: 'zoom' as const },
        ...(isMac ? [
          { type: 'separator' as const },
          { role: 'front' as const },
        ] : [
          { role: 'close' as const }
        ])
      ]
    },

    // Help menu
    { role: 'help' as const }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(() => {
  buildMenu();
  return createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

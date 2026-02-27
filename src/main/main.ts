import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeProject } from './analysis.js';
import { addRecentProject, getRecentProjects } from './recent-projects.js';

// Phase 3 imports
import { analyzeCodeHealth } from './analysis/codeMetrics.js';
import { getGitHistoryForFile, getFileChurn } from './analysis/gitAnalysis.js';
import type { GitBranch } from './git/branchManager.js';
import {
  isGitRepository,
  getBranches,
  getCurrentBranch,
  compareBranches,
  getFileAtBranch,
  listFilesAtBranch
} from './git/branchManager.js';

import { createSymbolIndex, findSymbolUsages } from './analysis/symbolSearch.js';
import { exportToMermaid, exportToPlantUML } from './analysis/diagramExport.js';
import { buildCallGraph, findCallChains } from './analysis/callGraph.js';
import { exportProjectToFile, importProjectFromFile, importToAnalysisResult, validateImport } from './analysis/projectExport.js';
import { analyzeDataFlow, rankFunctionsByImpact } from './data-flow.js';

import type { GraphNodeType, GraphEdgeType, CircularDependency } from '../shared/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !app.isPackaged;

// Store current project data for Phase 3 analysis
let currentNodes: GraphNodeType[] = [];
let currentEdges: GraphEdgeType[] = [];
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

ipcMain.handle('show-save-dialog', async (_event, options?: { defaultName?: string; filters?: Array<{ name: string; extensions: string[] }> }) => {
  const result = await dialog.showSaveDialog({
    defaultPath: options?.defaultName,
    filters: options?.filters || [
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['createDirectory']
  });
  if (result.canceled || !result.filePath) {
    return null;
  }
  return result.filePath;
});

ipcMain.handle('show-open-dialog', async (_event, options?: { filters?: Array<{ name: string; extensions: string[] }> }) => {
  const result = await dialog.showOpenDialog({
    filters: options?.filters || [
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

ipcMain.handle('analyze-project', async (_event, projectPath: string) => {
  currentProjectPath = projectPath;
  const analyzed = await analyzeProject(projectPath);
  currentNodes = analyzed.nodes;
  currentEdges = analyzed.edges;
  await addRecentProject(projectPath);
  return analyzed;
});

ipcMain.handle('load-demo-project', async () => {
  const demoPath = path.resolve(__dirname, '../../../demo-project');
  currentProjectPath = demoPath;
  const analyzed = await analyzeProject(demoPath);
  currentNodes = analyzed.nodes;
  currentEdges = analyzed.edges;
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

// Data Flow Analysis
ipcMain.handle('get-data-flow', async (_event, identifier: string, targetFile?: string, variable?: string) => {
  const analysisResult = {
    nodes: currentNodes,
    edges: currentEdges,
    projectPath: currentProjectPath,
    files: currentNodes.map(n => n.path),
    projectName: currentProjectPath.split(/[/\\]/).pop() || 'project',
    languageStats: {} as Record<string, number>,
  };

  return analyzeDataFlow(analysisResult, identifier, targetFile, variable);
});

ipcMain.handle('rank-functions-by-impact', async () => {
  const analysisResult = {
    nodes: currentNodes,
    edges: currentEdges,
    projectPath: currentProjectPath,
    files: currentNodes.map(n => n.path),
    projectName: currentProjectPath.split(/[/\\]/).pop() || 'project',
    languageStats: {} as Record<string, number>,
  };

  return rankFunctionsByImpact(analysisResult);
});

// Phase 6: Project Export/Import
ipcMain.handle('export-project-to-file', async (_event, outputPath: string, options = {}) => {
  const projectName = currentProjectPath.split(/[/\\]/).pop() || 'unnamed-project';
  return exportProjectToFile(
    currentNodes,
    currentEdges,
    currentProjectPath,
    projectName,
    outputPath,
    [] as CircularDependency[], // circularDependencies - would need to be tracked separately
    options
  );
});

ipcMain.handle('import-project-from-file', async (_event, filePath: string) => {
  const result = importProjectFromFile(filePath);
  if (result.success && result.data) {
    // Convert to analysis result format
    const analysisResult = importToAnalysisResult(result.data);
    // Update current project state
    currentNodes = analysisResult.nodes;
    currentProjectPath = analysisResult.projectPath;
    return {
      success: true,
      data: analysisResult,
      validation: result.validation,
    };
  }
  return result;
});

ipcMain.handle('validate-import-file', async (_event, filePath: string) => {
  const result = importProjectFromFile(filePath);
  if (result.success) {
    return result.validation;
  }
  return {
    valid: false,
    version: 'unknown',
    projectName: 'unknown',
    nodeCount: 0,
    edgeCount: 0,
    warnings: [],
    errors: [result.error || 'Unknown error'],
  };
});

// Phase 6: Git Branch Operations
ipcMain.handle('git-is-repo', async () => {
  return isGitRepository(currentProjectPath);
});

ipcMain.handle('git-get-branches', async () => {
  return getBranches(currentProjectPath);
});

ipcMain.handle('git-get-current-branch', async () => {
  return getCurrentBranch(currentProjectPath);
});

ipcMain.handle('git-analyze-branch', async (_event, branchName: string) => {
  // Analyze a specific branch without checking out
  // Get list of files at that branch and analyze them
  const files = await listFilesAtBranch(currentProjectPath, branchName);

  // Filter for analyzable files
  const analyzableFiles = files.filter(f =>
    /\.(ts|tsx|js|jsx)$/.test(f)
  );

  // Build nodes by reading each file
  const nodes: GraphNodeType[] = [];
  const edges: GraphEdgeType[] = [];

  for (const file of analyzableFiles) {
    const content = await getFileAtBranch(currentProjectPath, branchName, file);
    if (!content) continue;

    // For each file, we need to parse imports...
    // This is a simplified version - in production, we'd reuse the full analysis logic
    const lines = content.split(/\r?\n/).length;
    const previewLines = content.split(/\r?\n/).slice(0, 20);

    nodes.push({
      id: file,
      label: path.basename(file),
      path: file,
      imports: [], // Would need full parsing
      importedBy: [],
      lines,
      preview: previewLines.join('\n'),
    });
  }

  return {
    nodes,
    edges,
    projectPath: `<branch:${branchName}> ${currentProjectPath}`,
    files: analyzableFiles,
    projectName: `${branchName} - ${currentProjectPath.split(/[/\\]/).pop()}`,
  };
});

ipcMain.handle('git-compare-branches', async (_event, branchA: string, branchB: string) => {
  return compareBranches(currentProjectPath, branchA, branchB);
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
            },
            {
              label: 'From Export File…',
              accelerator: 'CmdOrCtrl+Shift+O',
              click(_item, focusedWindow) {
                (focusedWindow as BrowserWindow | null)?.webContents.send('menu-action', 'import-export-file');
              }
            }
          ]
        },
        { type: 'separator' as const },
        {
          label: 'Export Project…',
          accelerator: 'CmdOrCtrl+E',
          click(_item, focusedWindow) {
            (focusedWindow as BrowserWindow | null)?.webContents.send('menu-action', 'export-project');
          }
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

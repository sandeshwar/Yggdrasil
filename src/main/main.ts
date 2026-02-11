import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeProject } from './analysis.js';
import { addRecentProject, getRecentProjects } from './recent-projects.js';

// Phase 3 imports
import { analyzeCodeHealth } from './analysis/codeMetrics.js';
import { getGitHistoryForFile, getFileChurn } from './analysis/gitAnalysis.js';
import { detectHotspots } from './analysis/hotspotDetection.js';
import { createSymbolIndex, findSymbolUsages } from './analysis/symbolSearch.js';
import { exportToMermaid, exportToPlantUML } from './analysis/diagramExport.js';
import { buildCallGraph, findCallChains } from './analysis/callGraph.js';
import { filterFilesByAnalysis } from './analysis/analysisFilters.js';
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

ipcMain.handle('get-hotspots', async () => {
  // For large projects, use a more efficient approach
  // Limit to first 100 files and use smaller batches to avoid freezing
  const filesToAnalyze = currentNodes.slice(0, 100).map(n => n.path);

  // Use smaller batch size for better responsiveness
  const batchSize = 10;
  const churnData: any[] = [];

  // Process batches with small delays to allow event loop to run
  for (let i = 0; i < filesToAnalyze.length; i += batchSize) {
    const batch = filesToAnalyze.slice(i, i + batchSize);

    // Process this batch
    const batchResults = await Promise.allSettled(
      batch.map(async (filePath) => {
        try {
          return await getFileChurn(currentProjectPath, filePath);
        } catch {
          return null;
        }
      })
    );

    for (const result of batchResults) {
      if (result.status === 'fulfilled' && result.value) {
        churnData.push(result.value);
      }
    }

    // Small delay to allow UI to update (every 2 batches)
    if ((i / batchSize) % 2 === 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }

  return detectHotspots(churnData);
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

// Phase 3: Analysis Filters
ipcMain.handle('apply-analysis-filters', async (_event, filters) => {
  // For large projects, limit processing to avoid crashes
  // Only process first 300 files and batch the operations
  const nodesToProcess = currentNodes.slice(0, 300);

  // Determine which data we need based on active filters
  const needsMetrics = filters.minComplexity !== undefined ||
                       filters.maxComplexity !== undefined ||
                       filters.minMaintainabilityIndex !== undefined ||
                       filters.maxMaintainabilityIndex !== undefined ||
                       filters.minLinesOfCode !== undefined ||
                       filters.maxLinesOfCode !== undefined ||
                       filters.maxEfferentCoupling !== undefined ||
                       filters.maxAfferentCoupling !== undefined ||
                       filters.minInstability !== undefined ||
                       filters.maxInstability !== undefined;

  const needsChurn = filters.minChurnScore !== undefined ||
                     filters.maxChurnScore !== undefined;

  // Batch size for parallel processing
  const batchSize = 25;
  const fileData: any[] = [];

  for (let i = 0; i < nodesToProcess.length; i += batchSize) {
    const batch = nodesToProcess.slice(i, i + batchSize);

    const batchResults = await Promise.allSettled(
      batch.map(async (node) => {
        const result: { filePath: string; metrics?: any; churn?: any } = {
          filePath: node.path
        };

        // Only calculate metrics if needed
        if (needsMetrics) {
          try {
            result.metrics = await analyzeCodeHealth(
              node.path,
              node.preview || '',
              node.imports,
              new Set(node.importedBy)
            );
          } catch {}
        }

        // Only get churn if needed
        if (needsChurn) {
          try {
            result.churn = await getFileChurn(currentProjectPath, node.path);
          } catch {}
        }

        return result;
      })
    );

    for (const result of batchResults) {
      if (result.status === 'fulfilled' && result.value) {
        fileData.push(result.value);
      }
    }
  }

  return filterFilesByAnalysis(fileData, filters);
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

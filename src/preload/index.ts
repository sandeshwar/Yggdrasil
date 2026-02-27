import { contextBridge, ipcRenderer } from 'electron';
import type { Api } from '../shared/types.js';

const api: Api = {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  showSaveDialog: (options?) => ipcRenderer.invoke('show-save-dialog', options),
  showOpenDialog: (options?) => ipcRenderer.invoke('show-open-dialog', options),
  analyzeProject: (projectPath) => ipcRenderer.invoke('analyze-project', projectPath),
  loadDemoProject: () => ipcRenderer.invoke('load-demo-project'),
  getRecentProjects: () => ipcRenderer.invoke('get-recent-projects'),

  // Phase 3: Code Metrics
  getCodeMetrics: (filePath) => ipcRenderer.invoke('get-code-metrics', filePath),

  // Phase 3: Git Analysis
  getGitHistory: (filePath, limit) => ipcRenderer.invoke('get-git-history', filePath, limit),
  getFileChurn: (filePath) => ipcRenderer.invoke('get-file-churn', filePath),

  // Phase 3: Symbol Search
  searchSymbols: (query, options) => ipcRenderer.invoke('search-symbols', query, options),
  findSymbolUsages: (symbolName) => ipcRenderer.invoke('find-symbol-usages', symbolName),

  // Phase 3: Diagram Export
  exportToMermaid: (options) => ipcRenderer.invoke('export-to-mermaid', options),
  exportToPlantUML: (options) => ipcRenderer.invoke('export-to-plantuml', options),

  // Phase 3: Call Graph
  getCallGraph: (filePath) => ipcRenderer.invoke('get-call-graph', filePath),
  findCallChains: (functionName) => ipcRenderer.invoke('find-call-chains', functionName),

  // Data Flow Analysis
  getDataFlow: (identifier, targetFile?, variable?) => ipcRenderer.invoke('get-data-flow', identifier, targetFile, variable),
  rankFunctionsByImpact: () => ipcRenderer.invoke('rank-functions-by-impact'),

  // Phase 6: Project Export/Import
  exportProjectToFile: (outputPath, options?) => ipcRenderer.invoke('export-project-to-file', outputPath, options),
  importProjectFromFile: (filePath) => ipcRenderer.invoke('import-project-from-file', filePath),
  validateImportFile: (filePath) => ipcRenderer.invoke('validate-import-file', filePath),

  // Phase 6: Git Branch Operations
  gitIsRepo: () => ipcRenderer.invoke('git-is-repo'),
  gitGetBranches: () => ipcRenderer.invoke('git-get-branches'),
  gitGetCurrentBranch: () => ipcRenderer.invoke('git-get-current-branch'),
  gitAnalyzeBranch: (branchName: string) => ipcRenderer.invoke('git-analyze-branch', branchName),
  gitCompareBranches: (branchA: string, branchB: string) => ipcRenderer.invoke('git-compare-branches', branchA, branchB),

  // Native menu events
  onMenuAction: (callback) => {
    ipcRenderer.on('menu-action', (_event, action: string) => callback(action));
  },
  offMenuAction: (callback) => {
    ipcRenderer.removeListener('menu-action', (_event, action: string) => callback(action));
  },
};

contextBridge.exposeInMainWorld('yggdrasil', api);

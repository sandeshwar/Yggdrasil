import { contextBridge, ipcRenderer } from 'electron';
import type { Api } from '../shared/types.js';

const api: Api = {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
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

  // Native menu events
  onMenuAction: (callback) => {
    ipcRenderer.on('menu-action', (_event, action: string) => callback(action));
  },
  offMenuAction: (callback) => {
    ipcRenderer.removeListener('menu-action', (_event, action: string) => callback(action));
  },
};

contextBridge.exposeInMainWorld('yggdrasil', api);

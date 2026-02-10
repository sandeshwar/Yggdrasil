import { contextBridge, ipcRenderer } from 'electron';
import type { Api } from '../shared/types.js';

const api: Api = {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  analyzeProject: (projectPath) => ipcRenderer.invoke('analyze-project', projectPath),
  loadDemoProject: () => ipcRenderer.invoke('load-demo-project'),
  getRecentProjects: () => ipcRenderer.invoke('get-recent-projects')
};

contextBridge.exposeInMainWorld('yggdrasil', api);

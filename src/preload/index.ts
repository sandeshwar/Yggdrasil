import { contextBridge, ipcRenderer } from 'electron';
import type { Platform, Progress } from '../shared/platform.js';

const bridge: Platform = {
  assistant: {
    ask: (request) => ipcRenderer.invoke('assistant:ask', request),
    cancel: () => ipcRenderer.send('assistant:cancel'),
    apply: (id) => ipcRenderer.invoke('assistant:apply', id),
    undo: (workspace) => ipcRenderer.invoke('assistant:undo', workspace),
    lastEdit: (workspace) => ipcRenderer.invoke('assistant:last', workspace),
  },
  setNativeTheme: (theme) => ipcRenderer.send('app:theme', theme),
  open: (id) => ipcRenderer.invoke('project:open', id),
  recent: () => ipcRenderer.invoke('project:recent'),
  refresh: () => ipcRenderer.invoke('project:open', 'refresh'),
  cancel: () => ipcRenderer.send('project:cancel'),
  onProgress: (fn) => {
    const handler = (_: unknown, progress: Progress) => fn(progress);
    ipcRenderer.on('project:progress', handler);
    return () => ipcRenderer.removeListener('project:progress', handler);
  },
  query: (q) => ipcRenderer.invoke('project:query', q),
};
contextBridge.exposeInMainWorld('yggdrasil', bridge);

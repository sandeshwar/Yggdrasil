import { contextBridge, ipcRenderer } from 'electron';
import type { Platform, Progress } from '../shared/platform.js';

const bridge: Platform = {
  github: {
    request: (req) => ipcRenderer.invoke('github:request', req),
    cancel: () => ipcRenderer.send('github:cancel'),
  },
  lab: {
    list: (id) => ipcRenderer.invoke('lab:list', id),
    link: (id) => ipcRenderer.invoke('lab:link', id),
    unlink: (id, alias) => ipcRenderer.invoke('lab:unlink', id, alias),
    search: (id, term) => ipcRenderer.invoke('lab:search', id, term),
    source: (id, repo, path, start, count) => ipcRenderer.invoke('lab:source', id, repo, path, start, count),
    diagnose: (req) => ipcRenderer.invoke('lab:diagnose', req),
    verify: (id, probe) => ipcRenderer.invoke('lab:verify', id, probe),
    cancel: () => ipcRenderer.send('lab:cancel'),
  },
  assistant: {
    inquire: (req) => ipcRenderer.invoke('assistant:inquire', req),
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

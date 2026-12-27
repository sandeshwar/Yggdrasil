import { contextBridge, ipcRenderer } from 'electron';
import type { Platform, Progress } from '../shared/platform.js';

const bridge: Platform = {
  diagnostics: (id) => ipcRenderer.invoke('project:diagnostics', id),
  protection: () => ipcRenderer.invoke('profile:protection'),
  hub: { request: (req) => ipcRenderer.invoke('hub:request', req) },
  catalog: { open: (id) => ipcRenderer.invoke('catalog:open', id) },
  board: {
    identity: (id) => ipcRenderer.invoke('board:identity', id),
    request: (req) => ipcRenderer.invoke('board:request', req),
  },
  fleet: { request: (req) => ipcRenderer.invoke('fleet:request', req) },
  monitor: {
    status: (id, enabled) => ipcRenderer.invoke('project:monitor', id, enabled),
    subscribe: (fn) => {
      const listener = (_: unknown, state: Parameters<typeof fn>[0]) => fn(state);
      ipcRenderer.on('project:update', listener);
      return () => ipcRenderer.removeListener('project:update', listener);
    },
  },
  debugger: {
    request: (req) => ipcRenderer.invoke('debug:request', req),
    onChange: (fn) => {
      const handler = (_: unknown, state: Parameters<typeof fn>[0]) => fn(state);
      ipcRenderer.on('debug:state', handler);
      return () => ipcRenderer.removeListener('debug:state', handler);
    },
  },
  feed: {
    request: (req) => ipcRenderer.invoke('feed:request', req),
    onChange: (fn) => {
      const handler = (_: unknown, workspace: string) => fn(workspace);
      ipcRenderer.on('feed:change', handler);
      return () => ipcRenderer.removeListener('feed:change', handler);
    },
  },
  telemetry: {
    request: (req) => ipcRenderer.invoke('telemetry:request', req),
    onChange: (fn) => {
      const handler = (_: unknown, workspace: string) => fn(workspace);
      ipcRenderer.on('telemetry:change', handler);
      return () => ipcRenderer.removeListener('telemetry:change', handler);
    },
  },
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
    checkProject: (id, image, suite) => ipcRenderer.invoke('lab:project', id, image, suite),
    verify: (id, probe) => ipcRenderer.invoke('lab:verify', id, probe),
    cancel: () => ipcRenderer.send('lab:cancel'),
  },
  assistant: {
    loadConnection: () => ipcRenderer.invoke('assistant:load-connection'),
    saveConnection: (value) => ipcRenderer.invoke('assistant:save-connection', value),
    listModels: (source) => ipcRenderer.invoke('assistant:models', source),
    chatGPT: (action, client?: string) => ipcRenderer.invoke('assistant:chatgpt', action, client),
    disconnectChatGPT: () => ipcRenderer.invoke('assistant:disconnect-chatgpt'),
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

import { trustedRegistrar, registerLiveServices } from './ipc.js';
import type { FleetRequest } from '../shared/fleet.js';
import { profileKey, type ProfileKey } from './protection.js';
import { connection } from './hub/client.js';
import { TeamConnections } from './hub/desktop.js';
import type { HubRequest } from '../shared/hub.js';
import { identity, openTeam } from './team.js';
import { Worker } from 'node:worker_threads';
import type { CatalogShard } from '../shared/catalog.js';
import { EditJournal } from './assistant/journal.js';
import { NodeDebugger } from './debugger/index.js';
import { ReviewBoard } from './board.js';
import type { BoardRequest } from '../shared/board.js';
import { TraceReceiver } from './telemetry.js';
import { AgentFeed } from './feed.js';
import { combineSystems, type SystemsResult } from '../shared/systems.js';
import { GitHub } from './github.js';
import { Repositories } from './assistant/repositories.js';
import { AuriSettings } from './assistant/settings.js';
import { chatGPT } from './assistant/chatgpt.js';
import { listModels, resetProviderSession } from './assistant/transport.js';
import { AssistantController } from './assistant/controller.js';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent,
  type IpcMainEvent,
} from 'electron';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, realpath, lstat } from 'node:fs/promises';
import { basename, join, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OpenRequest } from './openRequest.js';
import { Session } from './session.js';
import type { Project, IndexStatus } from '../shared/platform.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const demo = join(app.getAppPath(), 'demo-project');
const entry = join(app.getAppPath(), 'dist', 'index.html');
const dev = !app.isPackaged && process.argv.includes('--dev');
const origin = dev ? 'http://127.0.0.1:5173/' : pathToFileURL(entry).href;
let win: BrowserWindow | undefined;
let rendererExits = 0;
let active: Session | undefined;
let operation: OpenRequest | undefined;
const github = new GitHub();
function emit(channel: string, data: unknown) {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, data);
}
const inspector = new NodeDebugger((state) => emit('debug:state', state));
// During open(), subscribers cannot read the receivers. Refresh them once
// reads are allowed again, only if the same workspace session survives.
function liveChange(channel: 'feed:change' | 'telemetry:change', id: string) {
  if (!operation && active?.project.id === id) emit(channel, id);
}
const feed = new AgentFeed(
  (id) => liveChange('feed:change', id),
  undefined,
  () => (operation ? undefined : active),
);
const telemetry = new TraceReceiver((id) => liveChange('telemetry:change', id));
let profileSecret: ProfileKey;
const board = new ReviewBoard();
const connections = new TeamConnections();
let catalogRequest: AbortController | undefined;
function closeConnections() {
  catalogRequest?.abort();
  resetProviderSession();
  connections.close();
  board.close();
  telemetry.close();
  inspector.close();
  feed.close();
  github.cancel();
  assistant.cancel();
}
const repositories = new Repositories(
  () => active,
  [app.getPath('userData')],
  (status) => {
    if (active?.project.id !== status.id) return;
    // Reads are blocked while the picker or a replacement workspace is open.
    // Coalesce linked updates until the renderer can safely request results.
    if (operation) {
      if (status.linked) operation.linkedChanged = true;
      return;
    }
    emit('project:update', status);
  },
);
const journal = new EditJournal(app.getPath('userData'));
async function checkRecovery() {
  try {
    const rows = journal.read();
    if (!rows) return;
    const result = await dialog.showMessageBox({
      type: 'warning',
      title: 'Interrupted Auri edit',
      message: 'Review an interrupted multi-file edit',
      detail:
        rows.map((r) => join(r.root, r.file)).join('\n') +
        '\n\nRestore the originals or keep the files as they are now. Both choices check for subsequent edits. Postponing keeps the recovery copies and blocks multi-file edits and changes to these files until recovery is resolved.',
      buttons: ['Decide on restart', 'Restore originals', 'Keep current files'],
      defaultId: 0,
      cancelId: 0,
    });
    if (result.response === 1 || result.response === 2) journal.recover(result.response === 1);
  } catch {
    dialog.showErrorBox(
      'Auri recovery paused',
      'A file changed or could not be verified. Inspect the recovery records and backups before proceeding.\n' +
        journal.file,
    );
  }
}
const assistant = new AssistantController(
  () => (operation ? undefined : active),
  async (file, undo) => {
    if (!win) return false;
    const verb = undo ? 'Undo' : 'Apply';
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Cancel', verb + ' edit'],
      defaultId: 0,
      cancelId: 0,
      message: verb + ' the reviewed changes?',
      detail:
        file +
        '\n\n' +
        (undo
          ? 'Restore the contents immediately before Auri’s last edit.'
          : 'Review every changed line before saving. This updates your working copy. No tests or commands will run.'),
    });
    return response === 1;
  },
  repositories,
  journal,
);
let recent: Project[] = [];
const data = app.getPath('userData');
const recentPath = join(data, 'workspaces.json');
const project = (location: string): Project => ({
  id: createHash('sha256').update(location).digest('hex'),
  name: basename(location) || location,
  location,
});
function trusted(event: IpcMainInvokeEvent | IpcMainEvent) {
  const frame = event.senderFrame;
  return (
    !!win && !win.isDestroyed() && !!frame && frame === win.webContents.mainFrame && frame.url === origin
  );
}
function requireWorkspace(id: string) {
  if (!active || operation || active.project.id !== id) throw new Error('Reopen your workspace.');
  return active;
}
const ipc = trustedRegistrar(ipcMain, trusted, requireWorkspace);
function cancel() {
  operation?.cancel();
}

async function cacheFile(location: string) {
  const profile = await realpath(data);
  const nested = relative(location, profile);
  if (!isAbsolute(nested) && nested !== '..' && !nested.startsWith('..' + sep)) {
    throw new Error('Choose a project folder that does not contain your application profile.');
  }
  const cache = join(profile, 'indexes');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const info = await lstat(cache);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)))
    throw new Error('A private workspace index directory is required.');
  const file = join(cache, project(location).id + '.sqlite');
  for (const suffix of ['', '-wal', '-shm']) {
    const existing = await lstat(file + suffix).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error('Invalid cache file.');
  }
  return file;
}

async function open(id: unknown) {
  if (typeof id !== 'string' || !win || operation) throw new Error('Cannot open workspace now.');
  const owner = win;
  const request = new OpenRequest();
  const original = active;
  operation = request;
  let previous: Session | undefined;
  let resume = false;
  const present = () => win === owner && !owner.isDestroyed() && !owner.webContents.isDestroyed();
  const current = () => !request.cancelled && present();
  try {
    let root: string | undefined;
    if (id === 'pick') {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (canceled) return null;
      root = filePaths[0];
    } else if (id === 'demo' || (id === 'refresh' && active?.project.id === 'demo')) root = demo;
    else if (id === 'refresh') root = active?.project.location;
    else root = recent.find((item) => item.id === id)?.location;
    if (!root) throw new Error('Unknown workspace. Select the folder again.');
    const location = await realpath(root);
    const info =
      root === demo ? { id: 'demo', name: 'demo-project', location: 'Built-in example' } : project(location);
    if (!['pick', 'demo'].includes(id) && info.id !== (id === 'refresh' ? active?.project.id : id))
      throw new Error('Workspace moved. Select the folder again.');
    const database = await cacheFile(location);
    if (!current()) return null;
    // A refresh or reopening the active folder replaces the same cache.
    // Suspend its old listener before it can consume the new change set.
    if (active?.root === location) {
      previous = active;
      resume = previous.status().enabled;
      if (resume) previous.status(false);
    }
    inspector.close();
    const onUpdate = (status: IndexStatus) => {
      if (active !== candidate || win !== owner || owner.isDestroyed()) return;
      if (operation === request) {
        // Loading linked checkouts can outlast a second save. Return the
        // newest committed snapshot with open() before emitting live events.
        if (status.workspace) request.latest = status.workspace;
        return;
      }
      if (status.workspace) void repositories.updatePrimary(status.workspace).catch(() => {});
      // Monitor health can change without a new committed workspace.
      feed.indexChanged();
      emit('project:update', repositories.status(status));
    };
    const candidate: Session = new Session(
      info,
      location,
      database,
      (p) => {
        if (current()) owner.webContents.send('project:progress', p);
      },
      info.id === 'demo' ? undefined : onUpdate,
      profileSecret,
    );
    request.pending = candidate;
    if (previous && !resume) candidate.status(false);
    const workspace = await candidate.load();
    if (!present() || !request.acceptLoaded(previous)) return null;
    closeConnections();
    assistant.reset(id === 'refresh');
    active?.close();
    active = candidate;
    request.pending = undefined;
    if (id !== 'refresh') repositories.reset();
    await request.bind(repositories, workspace, id === 'refresh');
    if (win !== owner || owner.isDestroyed()) return null;
    if (info.id !== 'demo') {
      recent = [info, ...recent.filter((row) => row.id !== info.id)].slice(0, 10);
      try {
        await writeFile(recentPath + '.tmp', JSON.stringify(recent.map((row) => row.location)), {
          mode: 0o600,
        });
        await rename(recentPath + '.tmp', recentPath);
      } catch {
        console.warn('Unable to persist workspace list.');
      }
    }
    if (request.latest) void repositories.updatePrimary(request.latest).catch(() => {});
    return request.result(workspace);
  } finally {
    request.pending?.close();
    operation = undefined;
    if (resume && active === previous) previous?.status(true);
    if (original && active === original && win === owner) {
      liveChange('feed:change', original.project.id);
      if (original.project.id !== 'demo') liveChange('telemetry:change', original.project.id);
    }
    if (request.linkedChanged && active && win === owner) {
      emit('project:update', { ...repositories.status(active.status()), linked: { alias: '', total: 0 } });
    }
  }
}

function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#171918' : '#fbfbf9';
}

function show() {
  const window = new BrowserWindow({
    width: 1510,
    height: 950,
    minWidth: 880,
    minHeight: 600,
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: {
      preload: join(here, '../../preload/preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  win = window;
  window.webContents.on('render-process-gone', async (_, details) => {
    closeConnections();
    if (details.reason === 'clean-exit' || window.isDestroyed() || win !== window) return;
    rendererExits++;
    cancel();
    assistant.reset();
    const choice = await dialog.showMessageBox(window, {
      type: 'warning',
      title: 'Workspace stopped',
      message: 'The workspace window closed unexpectedly.',
      detail:
        'The application disconnected active sessions. Unsaved drafts may be lost. Reopen Yggdrasil and check your files before retrying any edits.',
      buttons: ['Close', 'Reopen'],
      defaultId: 1,
      cancelId: 0,
    });
    if (window.isDestroyed() || win !== window) return;
    if (choice.response === 1) window.webContents.reload();
    else window.close();
  });
  window.webContents.on('did-start-loading', closeConnections);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    cancel();
    closeConnections();
    assistant.reset();
    repositories.reset();
    active?.close();
    active = undefined;
    win = undefined;
  });
  const ready = dev ? window.loadURL(origin) : window.loadFile(entry);
  ready.catch(() => {
    if (window.isDestroyed()) return;
    dialog.showErrorBox(
      'Yggdrasil failed to load',
      dev ? 'Restart the Vite server on port 5173.' : 'Rebuild or reinstall the desktop application.',
    );
    window.close();
  });
}

function registerProjects() {
  ipc.handle('project:open', async (id) => {
    const result = await open(id);
    if (id === 'refresh' && !result) throw new Error('Refresh cancelled.');
    return result;
  });
  ipc.handle('project:recent', () => {
    return recent;
  });
  ipc.handle('project:query', (q) => {
    if (!active) throw new Error('Open a workspace first.');
    if (q?.type === 'systems' && q.linked !== undefined) return linkedSystems(q.linked, q.dir);
    const result = active.query(q);
    // Invalidate outstanding grants immediately, including in-flight reads.
    if (q.type === 'recall' && !q.scope && q.action === 'delete') feed.forget(q.id);
    return result;
  });
  ipc.workspace('project:diagnostics', (current) => {
    const { enabled, watching, limited, updating } = current.status();
    return {
      schema: 1,
      version: app.getVersion(),
      runtime: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      rendererExits,
      mainMiB: Math.ceil(process.memoryUsage().rss / 1048576),
      monitor: { enabled, watching, limited, updating },
      index: current.metrics.summary(),
    };
  });
  async function linkedSystems(id: string, dir: string) {
    const current = requireWorkspace(id);
    const sessions = repositories
      .list()
      .map(({ alias }) => ({ repo: alias, session: repositories.resolve(alias) }));
    const graphs = await Promise.all(
      sessions.map(async ({ session, repo }) => ({
        repo,
        data: (await session.query({ type: 'systems', dir })) as SystemsResult,
      })),
    );
    if (
      current !== requireWorkspace(id) ||
      sessions.length !== repositories.list().length ||
      sessions.some(({ repo, session }) => repositories.resolve(repo) !== session)
    )
      throw new Error('Repositories changed. Scan again.');
    return combineSystems(graphs);
  }
  ipc.workspace('project:monitor', (current, _id, enabled) => {
    if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('Invalid monitor setting.');
    if (enabled !== undefined) repositories.monitor(enabled);
    return repositories.status(current.status(enabled));
  });
  ipc.on('app:theme', (theme: unknown) => {
    if (theme === 'system' || theme === 'light' || theme === 'dark') {
      nativeTheme.themeSource = theme;
    }
  });
  nativeTheme.on('updated', () => win?.setBackgroundColor(windowBackground()));
  ipc.on('project:cancel', () => {
    cancel();
  });
}

function registerTeamServices() {
  async function chooseService(id: string, reviews: boolean) {
    const owner = win;
    const original = requireWorkspace(id);
    if (!owner || id === 'demo') throw new Error('Open a local checkout first.');
    const picker = await dialog.showOpenDialog(owner, {
      title: 'Choose a private team connection',
      properties: ['openFile'],
      filters: [{ name: 'Team connection', extensions: ['json'] }],
    });
    if (picker.canceled || !picker.filePaths[0]) return;
    if (win !== owner || requireWorkspace(id) !== original) throw new Error('Workspace changed.');
    const config = connection(
      picker.filePaths[0],
      repositories.list().map((r) => repositories.resolve(r.alias).root),
    );
    const result = await dialog.showMessageBox(owner, {
      type: 'question',
      title: 'Connect to team service',
      message: reviews ? 'Use this team review board?' : 'Search these team indexes?',
      detail:
        config.endpoint +
        '\n\n' +
        (reviews
          ? 'Review project ' +
            config.project +
            '. Posted notes, paths, line numbers and file fingerprints will be shared with project members.'
          : 'Your submitted symbol searches and filters go to this service. No source files are uploaded.') +
        ' The access token stays in this session. Verify the address before connecting.',
      buttons: ['Cancel', 'Connect'],
      defaultId: 0,
      cancelId: 0,
    });
    if (win !== owner || requireWorkspace(id) !== original) throw new Error('Workspace changed.');
    if (result.response === 1) return config;
  }
  ipc.request('hub:request', async (original, req: HubRequest) => {
    if (req.workspace === 'demo') throw new Error('Open a local checkout first.');
    const result = await connections.request(req, () => chooseService(req.workspace, false));
    if (requireWorkspace(req.workspace) !== original) throw new Error('Workspace changed.');
    return result;
  });
  let loadingCatalog = false;
  ipc.workspace('catalog:open', async (current, id) => {
    const owner = win;
    if (!owner || loadingCatalog || id === 'demo')
      throw new Error('Open a workspace or wait for the current import.');
    loadingCatalog = true;
    try {
      const selection = await dialog.showOpenDialog(owner, {
        title: 'Open a folder of Yggdrasil catalog snapshots',
        properties: ['openDirectory'],
      });
      if (selection.canceled || !selection.filePaths[0]) return null;
      if (win !== owner || requireWorkspace(id) !== current) throw new Error('Workspace changed.');
      const worker = new Worker(new URL('./catalogWorker.js', import.meta.url), {
        workerData: selection.filePaths[0],
        resourceLimits: { maxOldGenerationSizeMb: 384 },
      });
      try {
        const result = await new Promise<CatalogShard[]>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('Catalog import timed out. Try a smaller folder.')),
            30000,
          );
          worker.once('message', ({ shards, error }) => (error ? reject(new Error(error)) : resolve(shards)));
          worker.once('error', () => reject(new Error('Catalog could not be read.')));
          worker.once('exit', () => {
            clearTimeout(timer);
            reject(new Error('Catalog import stopped.'));
          });
        });
        if (win !== owner || requireWorkspace(id) !== current) throw new Error('Workspace changed.');
        return result;
      } finally {
        await worker.terminate();
      }
    } finally {
      loadingCatalog = false;
    }
  });
  ipc.request('fleet:request', (current, req: FleetRequest) => {
    if (req.workspace === 'demo') throw new Error('Open a local workspace first.');
    return repositories.fleet(req, data, async (title, detail) => {
      const owner = win;
      if (!owner || assistant.busy) return false;
      const result = await dialog.showMessageBox(owner, {
        type: 'question',
        title,
        message: title,
        detail,
        buttons: ['Cancel', 'Continue'],
        defaultId: 0,
        cancelId: 0,
      });
      return (
        owner === win &&
        current === requireWorkspace(req.workspace) &&
        !assistant.busy &&
        result.response === 1
      );
    });
  });
  ipc.workspace('board:identity', (_, id) => {
    if (id === 'demo') throw new Error('Open a local workspace first.');
    return identity(data, profileSecret).key;
  });
  ipc.request('board:request', (session, req: BoardRequest) => {
    const owner = win;
    if (!owner || req.workspace === 'demo') throw new Error('Open a local workspace first.');
    function current() {
      if (win !== owner || requireWorkspace(req.workspace) !== session)
        throw new Error('Reopen the review board.');
    }
    const version = async (path: string) => {
      if (
        req.kind === 'publish' &&
        req.change.line &&
        !((await session.query({ type: 'source', path, start: req.change.line, count: 1 })) as string[])
          .length
      )
        throw new Error('Choose a line within the current file.');
      return (await session.query({ type: 'fileVersion', path })) as string;
    };
    return connections.review(
      req,
      () => chooseService(req.workspace, true),
      current,
      version,
      () =>
        board.request(req, {
          current,
          team: async () => {
            const result = await dialog.showOpenDialog(owner, {
              title: 'Choose a trusted local team roster',
              properties: ['openFile'],
              filters: [{ name: 'Team roster', extensions: ['json'] }],
            });
            current();
            if (result.canceled || !result.filePaths[0]) return;
            const team = openTeam(data, result.filePaths[0], profileSecret);
            const answer = await dialog.showMessageBox(owner, {
              type: 'question',
              title: 'Verify project access',
              message: 'Use this trusted roster?',
              detail:
                result.filePaths[0] +
                '\n\nProject ' +
                team.access.project +
                '\n' +
                team.access.name +
                ' · ' +
                team.access.role +
                ' · ' +
                team.access.members.length +
                ' members\n\nChoose a roster supplied independently by a trusted administrator. Anyone who controls it can assign names and roles.',
              buttons: ['Cancel', 'Choose board folder'],
              defaultId: 0,
              cancelId: 0,
            });
            if (answer.response === 1) return team;
          },
          protectedRoots: () => [data, ...repositories.list().map((r) => repositories.resolve(r.alias).root)],
          version,
          choose: async () => {
            const { filePaths, canceled } = await dialog.showOpenDialog(owner, {
              title: 'Select a trusted review folder',
              properties: ['openDirectory'],
            });
            if (canceled || !filePaths[0]) return;
            current();
            const answer = await dialog.showMessageBox(owner, {
              type: 'question',
              title: 'Connect review board?',
              message: 'Use a review board in this folder?',
              detail:
                'Yggdrasil reads and creates records inside “Yggdrasil reviews”. Anyone with folder access may read or change names, file paths, revision fingerprints and notes. Use a trusted shared folder.\n\n' +
                filePaths[0],
              buttons: ['Cancel', 'Connect'],
              defaultId: 0,
              cancelId: 0,
            });
            if (answer.response === 1) return filePaths[0];
          },
        }),
      () => board.close(),
    );
  });
}

function registerLab(modelSettings: AuriSettings) {
  ipc.workspace('lab:list', () => {
    return repositories.list();
  });
  ipc.workspace('lab:link', async (current, id) => {
    if (!win || assistant.busy || id === 'demo') throw new Error('Cannot link a repository now.');
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Link a local repository',
      properties: ['openDirectory'],
    });
    if (current !== requireWorkspace(id) || assistant.busy)
      throw new Error('Retry after the current operation.');
    if (!canceled && filePaths[0]) await repositories.link(filePaths[0]);
    return repositories.list();
  });
  ipc.workspace('lab:unlink', (_, _id, alias) => {
    if (assistant.busy) throw new Error('Wait for the current operation.');
    const remaining = repositories.unlink(alias);
    assistant.forget(alias);
    return remaining;
  });
  ipc.workspace('lab:source', (_, _id, repo, path, start, count) => {
    return repositories.source(repo, path, start, count);
  });
  ipc.workspace('lab:search', (_, _id, term) => {
    return repositories.search(term);
  });
  ipc.handle('lab:diagnose', (req) => {
    return assistant.diagnose(
      req?.connection ? { ...req, connection: modelSettings.authorize(req.connection) } : req,
    );
  });
  ipc.handle('lab:project', (id, image, suite) => {
    return assistant.checkProject(id, image, suite, async (detail: string) => {
      if (!win) return false;
      const owner = win;
      const result = await dialog.showMessageBox(owner, {
        type: 'warning',
        buttons: ['Cancel', 'Run project checks'],
        defaultId: 0,
        cancelId: 0,
        message: 'Run project code in local Docker?',
        detail,
      });
      return owner === win && result.response === 1;
    });
  });
  ipc.handle('lab:verify', (id, probe) => {
    return assistant.verify(id, probe);
  });
  ipc.on('lab:cancel', () => {
    if (!operation) repositories.cancel();
    assistant.cancel();
  });
}

function registerAssistant(modelSettings: AuriSettings) {
  ipc.handle('assistant:load-connection', () => {
    return modelSettings.load();
  });
  ipc.handle('assistant:save-connection', (value) => {
    return modelSettings.save(value);
  });
  ipc.handle('profile:protection', () => {
    return profileSecret === 'locked' ? 'locked' : profileSecret ? 'protected' : 'local';
  });
  ipc.handle('assistant:models', async (source) => {
    if (!active || operation) throw new Error('Open a workspace first.');
    catalogRequest?.abort();
    const controller = (catalogRequest = new AbortController());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    try {
      return await listModels(modelSettings.authorize(source), signal);
    } catch (error) {
      if (signal.aborted) throw new Error('Model lookup cancelled or timed out.');
      throw error;
    } finally {
      if (catalogRequest === controller) catalogRequest = undefined;
    }
  });
  ipc.handle('assistant:chatgpt', (action, client) => {
    if (!active || operation) throw new Error('Open a workspace first.');
    if (action === 'accounts') return chatGPT.accounts(data);
    if (action === 'login') return chatGPT.login(data, (url) => shell.openExternal(url), client);
    throw new Error('Unknown ChatGPT action.');
  });
  ipc.handle('assistant:disconnect-chatgpt', () => {
    return chatGPT.disconnect();
  });
  ipc.handle('assistant:inquire', (req) => {
    return assistant.inquire({ ...req, connection: modelSettings.authorize(req?.connection) });
  });
  ipc.handle('assistant:ask', (req) => {
    return assistant.ask(modelSettings.authorize(req));
  });
  ipc.handle('assistant:apply', (id) => {
    return assistant.write(id, false);
  });
  ipc.handle('assistant:undo', (id) => {
    return assistant.write(id, true);
  });
  ipc.handle('assistant:last', (id) => {
    return assistant.last(id);
  });
  ipc.on('assistant:cancel', () => {
    assistant.cancel();
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else
  app.whenReady().then(async () => {
    profileSecret = profileKey(data, safeStorage);
    const modelSettings = new AuriSettings(data, profileSecret);
    app.on('before-quit', () => modelSettings.beforeQuit());
    try {
      const paths: unknown = JSON.parse(await readFile(recentPath, 'utf8'));
      if (Array.isArray(paths))
        recent = paths
          .filter((p) => typeof p === 'string')
          .slice(0, 10)
          .map(project);
    } catch {
      /* No recent workspaces yet. */
    }
    app.on('second-instance', () => {
      if (win?.isMinimized()) win.restore();
      win?.focus();
    });
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((_web, _permission, cb) => cb(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    registerProjects();
    registerTeamServices();
    registerLiveServices(ipc, { feed, telemetry, inspector, github });
    registerLab(modelSettings);
    registerAssistant(modelSettings);
    await checkRecovery();
    show();
    app.on('activate', () => {
      if (!win) show();
    });
  });
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

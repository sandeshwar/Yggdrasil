import { continueWorkspace } from './session';
import { transferCapture } from './flow/captures';
import { transferRecording } from './assistant/recording';
import { useState, useEffect, useRef } from 'react';
import { FolderOpen, Folder, BookOpen } from 'lucide-react';
import type { Project, Progress, Workspace } from '../shared/platform';
import { IndexRevision, api, Logo, message, Modal, NativeDialog, number } from './ui';
import { Workbench, type Snapshot } from './Workbench';
function Workspaces({ choose, desktop }: { choose: (id: string) => void; desktop: boolean }) {
  const [recent, set] = useState<Project[]>([]);
  useEffect(() => {
    api()
      .recent()
      .then(set)
      .catch(() => {});
  }, []);
  return (
    <div className="dialog-body scroll">
      <button className="choice" onClick={() => choose('pick')}>
        <FolderOpen />
        <span>
          Open folder<small>Analyze a local codebase</small>
        </span>
      </button>
      <button className="choice" onClick={() => choose('demo')}>
        <BookOpen />
        <span>
          Demo project<small>Explore the bundled React app</small>
        </span>
      </button>
      {recent.length > 0 && <h3>Recent workspaces</h3>}
      {recent.map((item) => (
        <button className="choice" key={item.id} onClick={() => choose(item.id)}>
          <Folder />
          <span className="clip">
            {item.name}
            <small>{item.location}</small>
          </span>
        </button>
      ))}
      <p className="muted">
        {desktop
          ? 'Indexing stays on this machine. Auri only sends context to a model when you choose to send it.'
          : 'Files stay in this browser tab. For larger repositories and Git history, use the desktop app.'}
      </p>
    </div>
  );
}

export function App({ desktop }: { desktop: boolean }) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [busy, loading] = useState(true);
  const [progress, report] = useState<Progress>();
  const [error, fail] = useState('');
  const [projects, showProjects] = useState(false);
  const [revision, revise] = useState(0);
  const [restore, remember] = useState<Snapshot>();
  const selected = useRef<Snapshot>();
  const inFlight = useRef(false);
  // Both completion paths publish synchronously here, even when React batches
  // a monitor event and the last detail lookup of a refresh into one render.
  const latest = useRef<Workspace>();
  function publish(next: Workspace) {
    latest.current = next;
    setWorkspace(next);
  }
  async function open(id: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    showProjects(false);
    loading(true);
    fail('');
    report(undefined);
    try {
      const next = id === 'refresh' ? await api().refresh() : await api().open(id);
      if (!next) return;
      let keep: Snapshot | undefined;
      if (
        id === 'refresh' &&
        selected.current &&
        next.id === workspace?.id &&
        (desktop || next.name === workspace.name)
      ) {
        try {
          const { current, mode, auri } = selected.current;
          await api().query({ type: 'detail', path: current.path });
          let root = current.root;
          if (root && root !== current.path) {
            try {
              await api().query({ type: 'detail', path: root });
            } catch {
              root = current.path;
            }
          }
          keep = {
            mode,
            auri: auri && { path: auri.path, line: auri.line },
            current: {
              ...current,
              root,
              route: undefined,
              filter: undefined,
              comparison: undefined,
              zoom: undefined,
            },
          };
        } catch {
          /* File deleted. Start at the next available file. */
        }
      }
      const live = latest.current;
      // A refresh starts a fresh session. If a monitor update overtook the
      // lookup, copy its snapshot without inheriting the old session key.
      const result =
        desktop && id === 'refresh' && live?.id === next.id && live.summary.updated > next.summary.updated
          ? { ...live }
          : next;
      if (desktop && id === 'refresh' && workspace) transferRecording(workspace, result);
      if (keep && result !== next) keep.current.validate = true;
      remember(keep);
      publish(result);
      revise((n) => n + 1);
      document.title = result.name + ' · Yggdrasil';
    } catch (e) {
      const detail = message(e);
      if (!/cancelled/i.test(detail)) fail(detail);
    } finally {
      loading(false);
      inFlight.current = false;
    }
  }
  useEffect(
    () =>
      api().monitor?.subscribe((status) => {
        const next = status.workspace;
        if (!next) return;
        const previous = latest.current;
        if (!previous || previous.id !== next.id || previous.summary.updated >= next.summary.updated) return;
        continueWorkspace(previous, next);
        transferCapture(previous, next);
        publish(next);
      }),
    [],
  );
  useEffect(() => {
    const off = api().onProgress(report);
    void open('demo');
    return off;
  }, []);
  return (
    <div className="shell">
      {workspace ? (
        <IndexRevision.Provider value={workspace.summary.updated}>
          <Workbench
            key={revision}
            workspace={workspace}
            desktop={desktop}
            choose={() => showProjects(true)}
            pick={() => open('pick')}
            refresh={() => open('refresh')}
            start={restore}
            selected={selected}
            blocked={busy || projects || !!error}
          />
        </IndexRevision.Provider>
      ) : (
        <div className="empty">
          <Logo />
          <h2>Yggdrasil</h2>
          <button className="primary" onClick={() => showProjects(true)}>
            Open workspace
          </button>
        </div>
      )}
      {projects && (
        <Modal title="Open workspace" close={() => showProjects(false)}>
          <Workspaces desktop={desktop} choose={open} />
        </Modal>
      )}
      {busy && (
        <NativeDialog className="overlay" title="Opening workspace" cancel={() => api().cancel()}>
          <div className="loading">
            <Logo />
            <h3 role="status" aria-atomic="true">
              {progress?.phase || 'Opening workspace…'}
            </h3>
            <progress
              aria-label="Workspace indexing"
              max={progress?.total || 1}
              value={progress?.total ? progress.done : undefined}
            />
            <p className="muted">
              {progress && number(progress.done) + (progress.total ? ' / ' + number(progress.total) : '')}
            </p>
            <button className="small" onClick={() => api().cancel()}>
              Cancel
            </button>
          </div>
        </NativeDialog>
      )}
      {error && (
        <Modal title="Unable to open workspace" close={() => fail('')}>
          <div className="dialog-body">
            <p className="wrap">{error}</p>
            <button
              className="primary"
              onClick={() => {
                fail('');
                showProjects(true);
              }}
            >
              Choose another folder
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

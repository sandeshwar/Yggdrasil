import { useState } from 'react';
import { Folder, FolderOpen, X, Download, ArrowUpRight, ArrowDownLeft } from 'lucide-react';
import type { Graph, Workspace } from '../shared/platform';
import { api, Modal, base, download, type Go } from './ui';
import { WorkspaceStats } from './Explorer';
import { diagram } from './export';
export function FolderInfo({
  graph,
  path,
  drill,
  select,
  close,
}: {
  graph: Graph;
  path: string;
  drill: (path: string) => void;
  select: (path: string) => void;
  close: () => void;
}) {
  const node = graph.nodes.find((n) => n.path === path);
  const links = graph.edges.filter((e) => e.to === path || e.from === path);
  return (
    <aside className="inspector">
      <header className="panel-title">
        <span>Inspector</span>
        <button className="icon" title="Close folder details" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="scroll">
        <div className="file-info">
          <h2 className="wrap">
            <Folder size={19} />
            {path === '.' ? 'Workspace root' : base(path)}
          </h2>
          <p className="muted wrap">
            {path} · {node?.count ?? 0} files
          </p>
          <button className="primary" onClick={() => drill(path)}>
            <FolderOpen size={15} />
            Explore folder
          </button>
        </div>
        <div className="panel-title">Connections</div>
        {links.map((e, i) => {
          const out = e.from === path;
          const other = out ? e.to : e.from;
          return (
            <button key={i} className="file-link" title={other} onClick={() => select(other)}>
              {out ? <ArrowUpRight size={16} /> : <ArrowDownLeft size={16} />}
              <span className="clip">{other}</span>
              <small>{e.weight ?? 1}</small>
            </button>
          );
        })}
        {!links.length && <div className="hint">No links in this view</div>}
      </div>
    </aside>
  );
}

function SupportReport({ workspace }: { workspace: Workspace }) {
  const [body, preview] = useState('');
  const [failed, fail] = useState(false);
  const diagnostics = api()?.diagnostics;
  if (!diagnostics) return null;
  async function collect() {
    fail(false);
    try {
      const status = await diagnostics!(workspace.id);
      const { files, symbols, edges, skipped } = workspace.summary;
      preview(JSON.stringify({ ...status, workspace: { files, symbols, edges, skipped } }, null, 2));
    } catch {
      fail(true);
      preview('');
    }
  }
  return (
    <section>
      <h3>Support diagnostics</h3>
      <p>
        Preview runtime versions, index counts and recent timings. This report excludes file names, source,
        prompts and credentials. Nothing is sent automatically.
      </p>
      <button className="small" onClick={collect}>
        {body ? 'Refresh diagnostics' : 'Preview diagnostics'}
      </button>
      {failed && <p role="alert">Reopen the workspace to collect diagnostics.</p>}
      {body && (
        <>
          <pre
            className="scroll"
            tabIndex={0}
            aria-label="Diagnostic report"
            style={{ maxHeight: 180, overflow: 'auto', fontSize: 12 }}
          >
            {body}
          </pre>
          <button className="small" onClick={() => download('yggdrasil-diagnostics.json', body)}>
            <Download size={14} /> Save report
          </button>
        </>
      )}
    </section>
  );
}
export function InfoDialog({
  modal,
  go,
  close,
  workspace,
  map,
}: {
  modal: 'stats' | 'help' | 'export';
  go: Go;
  close: () => void;
  workspace: Workspace;
  map?: Graph;
}) {
  return (
    <Modal
      title={
        modal === 'stats'
          ? 'Workspace details'
          : modal === 'help'
            ? 'Explore Yggdrasil'
            : 'Export current map'
      }
      close={() => close()}
    >
      {modal === 'stats' ? (
        <WorkspaceStats
          workspace={workspace}
          go={(file) => {
            close();
            go(file, 'Source');
          }}
        />
      ) : modal === 'help' ? (
        <div className="dialog-body scroll">
          <h3>Explore dependencies</h3>
          <p>
            Click a node to inspect it. Double-click to focus the map. Switch the scope to Architecture to
            explore folders across the entire repository.
          </p>
          <p>
            Import a sampled CPU profile in Profile to inspect hotspots and open matching frames in Source.
          </p>
          <p>
            Use Impact to trace a chain of imports or find files that depend on your selection. Paste an error
            stack into Stack trace to jump to matching source lines.
          </p>
          <h3>Investigate a change</h3>
          <p>
            Use Zoom to move from folders to symbols. In Flow, compare inferred calls with a recorded
            OpenTelemetry trace. Save a view and add notes with the bookmark button.
          </p>
          <p>
            On desktop, Review compares local Git revisions. Auri can send your chosen context to an optional
            model. Inspect the preview and check the destination before sending.
          </p>
          {Object.entries({
            'Search files': 'Ctrl K',
            'Search text': 'Ctrl Shift F',
            'Open workspace': 'Ctrl O',
            'Back / forward': 'Alt ← / →',
            'Toggle explorer': 'Ctrl B',
            'Toggle Auri': 'Ctrl / ⌘ J',
            Investigations: 'Ctrl Shift B',
            'Find in source page': 'Ctrl F',
            'Keyboard help': '?',
          }).map(([action, key]) => (
            <div className="shortcut" key={key}>
              {action}
              <kbd>{/Mac/.test(navigator.platform) ? key.replace('Ctrl', '⌘') : key}</kbd>
            </div>
          ))}
          <p className="muted">
            Refresh the index after local changes. The map shows static dependencies. Confirm runtime behavior
            in your debugger.
          </p>
          <SupportReport workspace={workspace} />
        </div>
      ) : (
        map && (
          <div className="dialog-body">
            <p className="muted">
              {map.nodes.length} nodes and {map.edges.length} links in the current view.
            </p>
            {(['json', 'mmd', 'puml'] as const).map((format, i) => (
              <button
                key={format}
                className="choice"
                onClick={() => {
                  download('yggdrasil.' + format, diagram(map, format));
                  close();
                }}
              >
                <Download size={16} />
                {['JSON', 'Mermaid', 'PlantUML'][i]}
              </button>
            ))}
          </div>
        )
      )}
    </Modal>
  );
}

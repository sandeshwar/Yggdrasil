import { useEffect, useState, useRef, useContext } from 'react';
import { ChevronRight, Folder, FolderOpen, ListCollapse, Search, ChartNoAxesColumn } from 'lucide-react';
import { type Workspace, type Entry, PAGE_SIZE } from '../shared/platform';
import { IndexRevision, base, api, message, FileMark, type Go, number } from './ui';
import { useScheme } from './Appearance';
import { languageColor } from './theme';

function Branch({
  dir,
  depth,
  selected,
  go,
  expanded,
  toggle,
}: {
  dir: string;
  depth: number;
  selected: string;
  go: Go;
  expanded: Set<string>;
  toggle: (path: string) => void;
}) {
  const revision = useContext(IndexRevision);
  const generation = useRef(revision);
  const [list, set] = useState<Entry[]>([]);
  const [more, setMore] = useState(true);
  const [error, fail] = useState('');
  const [offset, page] = useState(0);
  const [loading, busy] = useState(false);
  useEffect(() => {
    let mounted = true;
    if (generation.current !== revision) {
      generation.current = revision;
      set([]);
      page(0);
      if (offset !== 0) return;
    }
    fail('');
    busy(true);
    api()
      .query({ type: 'list', dir, offset })
      .then(
        (items) => {
          if (!mounted) return;
          set((current) => (offset === 0 ? items : [...current, ...items]));
          setMore(items.length === PAGE_SIZE);
          busy(false);
        },
        (e) => {
          if (mounted) {
            fail(message(e));
            busy(false);
          }
        },
      );
    return () => {
      mounted = false;
    };
  }, [dir, offset, revision]);
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' });
  }, [selected, list]);
  // Include an off-page selection without enumerating every earlier sibling.
  const prefix = dir ? dir + '/' : '';
  const child = selected.startsWith(prefix) ? prefix + selected.slice(prefix.length).split('/')[0] : '';
  const pin = child && more && !list.some((f) => f.path === child);
  const displayed = pin ? [{ path: child, directory: child !== selected, language: 'Text' }, ...list] : list;
  return (
    <>
      {displayed.map((file) => {
        const open = expanded.has(file.path);
        const Icon = open ? FolderOpen : Folder;
        return (
          <div key={file.path}>
            <button
              ref={file.path === selected ? active : null}
              className={'tree-item ' + (file.path === selected ? 'chosen' : '')}
              title={file.path}
              style={{ paddingLeft: 12 + Math.min(depth, 12) * 14 }}
              aria-expanded={file.directory ? open : undefined}
              onClick={() => (file.directory ? toggle(file.path) : go(file.path))}
              onDoubleClick={() => {
                if (!file.directory) go(file.path, 'Source');
              }}
            >
              {file.directory ? (
                <>
                  <ChevronRight size={13} className={open ? 'down' : ''} />
                  <Icon size={16} className="tree-folder" />
                </>
              ) : (
                <>
                  <span className="indent" />
                  <FileMark lang={file.language} />
                </>
              )}
              <span className="clip">{base(file.path)}</span>
            </button>
            {file.directory && open && (
              <Branch
                dir={file.path}
                depth={depth + 1}
                selected={selected}
                go={go}
                expanded={expanded}
                toggle={toggle}
              />
            )}
          </div>
        );
      })}
      {error ? (
        <p className="hint">{error}</p>
      ) : (
        more && (
          <button className="small more" disabled={loading} onClick={() => page(list.length)}>
            {loading ? 'Loading…' : 'Show more'}
          </button>
        )
      )}
    </>
  );
}

function ancestors(path: string) {
  const parts = path.split('/');
  parts.pop();
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}
export function Explorer({
  workspace,
  selected,
  go,
  stats,
  search,
}: {
  workspace: Workspace;
  selected: string;
  go: Go;
  stats: () => void;
  search: () => void;
}) {
  const [expanded, set] = useState(
    () => new Set(workspace.id === 'demo' ? ['src', 'components', 'styles'] : ancestors(selected)),
  );
  useEffect(() => {
    set((previous) => new Set([...previous, ...ancestors(selected)]));
  }, [selected]);
  function toggle(path: string) {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    set(next);
  }
  const scheme = useScheme();
  const summary = workspace.summary;
  return (
    <aside className="explorer" aria-label="Explorer">
      <header className="panel-title">
        <span>Explorer</span>
        <button className="icon" title="Search files" autoFocus={window.innerWidth < 930} onClick={search}>
          <Search size={15} />
        </button>
        <button className="icon" title="Collapse folders" onClick={() => set(new Set())}>
          <ListCollapse size={16} />
        </button>
      </header>
      <div className="branches scroll">
        <Branch dir="" depth={0} selected={selected} go={go} expanded={expanded} toggle={toggle} />
      </div>
      <button className="languages" title="Workspace details" onClick={stats}>
        <div className="spread">
          <span>Languages</span>
          <ChartNoAxesColumn size={15} />
        </div>
        <div className="bar">
          {summary.languages.map((lang) => (
            <i key={lang.name} style={{ flex: lang.count, background: languageColor(lang.name, scheme) }} />
          ))}
        </div>
        {summary.languages.slice(0, 3).map((lang) => (
          <div key={lang.name} className="langrow">
            <i style={{ background: languageColor(lang.name, scheme) }} />
            {lang.name}
            <span>{number(lang.count)}</span>
          </div>
        ))}
        {summary.languages.length > 3 && <small>+ {summary.languages.length - 3} more</small>}
      </button>
    </aside>
  );
}

export function WorkspaceStats({ workspace, go }: { workspace: Workspace; go: Go }) {
  const scheme = useScheme();
  const { summary: s } = workspace;
  return (
    <div className="dialog-body scroll">
      <h3>{workspace.name}</h3>
      <div className="muted wrap">{workspace.location}</div>
      <div className="stats">
        {[
          [s.files, 'Files'],
          [s.edges, 'Links'],
          [s.symbols, 'Symbols'],
        ].map(([n, label]) => (
          <div key={label}>
            <strong>{number(Number(n))}</strong>
            {label}
          </div>
        ))}
      </div>
      <p className="muted">
        Indexed {new Date(s.updated).toLocaleString()} · {number(s.skipped)} skipped
        {s.reused !== undefined ? ' · ' + number(s.reused) + ' reused' : ''}
      </p>
      {s.warnings?.map((w, i) => (
        <p key={i} className="warning wrap">
          {w}
        </p>
      ))}
      {!!s.frameworks?.length && (
        <>
          <h3>Detected frameworks</h3>
          {s.frameworks.map((f) => (
            <div key={f.name} className="framework">
              <strong>{f.name}</strong> <small>{f.detail}</small>
              <div>
                {f.evidence.map((p) => (
                  <button className="clip" key={p} title={p} onClick={() => go(p, 'Source')}>
                    {p}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
      <h3>Languages</h3>
      {s.languages.map((lang) => (
        <div key={lang.name} className="langrow">
          <i style={{ background: languageColor(lang.name, scheme) }} />
          {lang.name}
          <span>{number(lang.count)} files</span>
        </div>
      ))}
      <p className="muted">
        Links represent statically resolved imports. Dynamic loading, external libraries and ambiguous imports
        may not appear on the map.
      </p>
    </div>
  );
}

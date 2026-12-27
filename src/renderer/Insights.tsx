import { report } from '../shared/reports';
import { useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  ArrowRight,
  Braces,
  CircleDot,
  CodeXml,
  CornerDownRight,
  Copy,
  FileCode2,
  Focus,
  GitCommitHorizontal,
  GitFork,
  History as HistoryIcon,
  X,
  TriangleAlert,
  Route,
} from 'lucide-react';
import { type Detail, type Graph } from '../shared/platform';
import { base, download, FileMark, type Go, number, Pending, size, useQuery, type View } from './ui';

export function Inspector({
  detail,
  go,
  view,
  close,
  copy,
  focus,
}: {
  detail: Detail;
  go: Go;
  view: View;
  close: () => void;
  copy: (path: string) => void;
  focus: string | null;
}) {
  const { path, imports, dependents, symbols } = detail;
  const mainAction = view === 'Source' ? 'Map' : 'Source';
  return (
    <aside className="inspector">
      <header className="panel-title">
        <span>Inspector</span>
        <button title="Hide inspector" className="icon" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="scroll">
        <div className="file-info">
          <h2 title={path}>
            <FileMark lang={detail.language} />
            <span className="clip">{base(path)}</span>
          </h2>
          <div className="path">
            <span className="clip" title={path}>
              {path}
            </span>
            <button className="icon" onClick={() => copy(path)} title="Copy relative path">
              <Copy size={13} />
            </button>
          </div>
          <div className="meta">
            <span>{detail.language}</span>
            <span>{number(detail.lines)} lines</span>
            <span>{size(detail.bytes)}</span>
          </div>
          <div className="file-buttons">
            <button className="primary" onClick={() => go(path, mainAction)}>
              {mainAction === 'Source' ? <CodeXml size={16} /> : <GitFork size={15} />}View{' '}
              {mainAction.toLowerCase()}
            </button>
            {view === 'Map' && focus !== path ? (
              <button className="small" title="Focus map on file" onClick={() => go(path, 'Map')}>
                <Focus size={15} />
                Focus
              </button>
            ) : (
              <button className="small" title="Analyze impact" onClick={() => go(path, 'Impact')}>
                <Route size={15} />
                Impact
              </button>
            )}
          </div>
        </div>
        {detail.truncated && <p className="hint">Long lists limited to the first 500 entries.</p>}
        <details open>
          <summary>
            <ArrowUpRight size={16} color="var(--accent)" />
            Imports <em>{imports.length}</em>
          </summary>
          {imports.map((item, i) => (
            <button
              key={i}
              title={item.target || 'Unresolved or external · view import'}
              className="file-link"
              onClick={() => (item.target ? go(item.target) : go(path, 'Source', item.line))}
            >
              {item.target ? <FileCode2 size={14} /> : <Braces size={14} />}
              <span className="clip">{item.target ? base(item.target) : item.specifier}</span>
              <small>{item.target ? 'L' + item.line : 'Unresolved'}</small>
            </button>
          ))}
          {!imports.length && <div className="hint">No imports detected</div>}
        </details>
        <details open>
          <summary>
            <ArrowDownRight size={16} color="var(--caller)" />
            Imported by <em>{dependents.length}</em>
          </summary>
          {dependents.map((item) => (
            <button
              key={item.path}
              title={item.path}
              className="file-link"
              onClick={() => go(item.path, view === 'Source' ? 'Source' : undefined, item.line)}
            >
              <FileCode2 size={14} />
              <span className="clip">{base(item.path)}</span>
              <small>L{item.line}</small>
            </button>
          ))}
          {!dependents.length && <div className="hint">No incoming links</div>}
        </details>
        <details open>
          <summary>
            <Braces size={15} color="var(--ink)" />
            Symbols <em>{symbols.length}</em>
          </summary>
          {symbols.map((item, i) => (
            <button
              key={i}
              title={item.name + ' · ' + item.kind}
              className="file-link"
              onClick={() => go(path, 'Source', item.line)}
            >
              <span className="symbol">{item.kind.slice(0, 3)}</span>
              <span className="clip">{item.name}</span>
              <small>L{item.line}</small>
            </button>
          ))}
          {!symbols.length && <div className="hint">No definitions detected</div>}
        </details>
      </div>
    </aside>
  );
}

function RouteList({ paths, go, onMap }: { paths: string[]; go: Go; onMap?: () => void }) {
  const [limit, more] = useState(50);
  return (
    <ol className="route">
      {onMap && (
        <li>
          <button onClick={onMap}>
            <GitFork size={15} />
            Show path on map
          </button>
        </li>
      )}
      {paths.slice(0, limit).map((path, i) => (
        <li key={i}>
          <button onClick={() => go(path, 'Source')}>
            {i === 0 ? <CircleDot size={15} /> : <CornerDownRight size={15} />}
            <span className="wrap">{path}</span>
          </button>
        </li>
      ))}
      {paths.length > limit && (
        <li>
          <button onClick={() => more(limit + 50)}>Show more</button>
        </li>
      )}
    </ol>
  );
}

export function Impact({
  detail,
  target,
  choose,
  go,
  onMap,
}: {
  detail: Detail;
  onMap: (map: Graph) => void;
  target?: string;
  choose: () => void;
  go: Go;
}) {
  const path = detail.path;
  const { data, error } = useQuery({ type: 'impact', path });
  const [inbound, from] = useState('');
  const reverse = useQuery(inbound ? { type: 'trace', path: inbound, target: path } : null);
  const trace = useQuery(target ? { type: 'trace', path, target } : null);
  const [max, more] = useState(50);
  if (!data) return <Pending error={error} />;
  const findings = report(detail, data);
  const direct = data.affected.filter((a) => a.depth === 1).length;
  return (
    <div className="scroll insights">
      <div className="spread">
        <h2>Change impact</h2>
        <button
          className="small"
          onClick={() => download('impact.json', JSON.stringify({ path, ...data, findings }, null, 2))}
        >
          Export report
        </button>
      </div>
      <p className="muted">Files linked to {base(path)} through direct and indirect imports.</p>
      <div className="stats">
        <div>
          <strong>{number(data.affected.length)}</strong>Affected files
        </div>
        <div>
          <strong>{number(direct)}</strong>Direct
        </div>
        <div>
          <strong>{number(data.affected.length - direct)}</strong>Indirect
        </div>
      </div>
      {data.truncated && (
        <p className="warning">Traversal limit reached. Counts or cycle results may be incomplete.</p>
      )}
      {data.cycle.length ? (
        <>
          <h3 className="warning">
            <TriangleAlert size={16} />
            Circular dependency
          </h3>
          <RouteList paths={data.cycle} go={go} />
        </>
      ) : (
        <p className="muted">No import cycle found through this file.</p>
      )}
      {findings.map((f, i) => (
        <div key={i} className="finding">
          <h3 className={f.level === 'warning' ? 'warning' : ''}>{f.title}</h3>
          <p className="muted wrap">{f.description}</p>
          {f.locations.map((l, j) => (
            <button key={j} onClick={() => go(l.path, 'Source', l.line)} className="file-link">
              <FileCode2 size={15} />
              <span className="clip">{l.path}</span>
              <small>L{l.line}</small>
            </button>
          ))}
        </div>
      ))}
      <div className="trace">
        <div className="spread">
          <h3>
            <Route size={16} />
            Dependency path
          </h3>
          <button className="small" onClick={choose}>
            {target ? 'Change destination' : 'Choose destination'}
            <ArrowRight size={14} />
          </button>
        </div>
        {target ? (
          trace.data ? (
            trace.data.path.length ? (
              <RouteList paths={trace.data.path} go={go} onMap={() => onMap(trace.data!.graph)} />
            ) : (
              <p className="muted wrap">
                No import path found to {target}
                {trace.data.truncated ? ' within traversal limits.' : '.'}
              </p>
            )
          ) : (
            <Pending error={trace.error} />
          )
        ) : (
          <p className="muted">Find the shortest chain of imports from {base(path)} to another file.</p>
        )}
      </div>
      <h3>Affected files</h3>
      {!data.affected.length && <p className="muted">No indexed file imports this file.</p>}
      {data.affected.slice(0, max).map(({ path: other, depth }) => (
        <div key={other}>
          <div className="spread">
            <button className="file-link" title={other} onClick={() => go(other, 'Source')}>
              <FileCode2 size={16} />
              <span className="clip">{other}</span>
              <small>{depth === 1 ? 'Direct' : depth + ' hops'}</small>
            </button>
            <button
              className="small"
              aria-expanded={inbound === other}
              onClick={() => from(other === inbound ? '' : other)}
            >
              <Route size={14} />
              Trace
            </button>
          </div>
          {other === inbound &&
            (reverse.data ? (
              reverse.data.path.length ? (
                <RouteList paths={reverse.data.path} go={go} onMap={() => onMap(reverse.data!.graph)} />
              ) : (
                <p>Path beyond search limit.</p>
              )
            ) : (
              <Pending error={reverse.error} />
            ))}
        </div>
      ))}
      {data.affected.length > max && (
        <button className="small more" onClick={() => more(max + 50)}>
          Show more
        </button>
      )}
    </div>
  );
}

export function History({ path, go, copy }: { path: string; go: Go; copy: (s: string) => void }) {
  const { data, error } = useQuery({ type: 'history', path });
  const [revision, set] = useState('');
  const patch = useQuery(revision ? { type: 'compare', path, revision } : null);
  if (revision)
    return (
      <div className="diff-pane">
        <div className="pager">
          <button className="small" onClick={() => set('')}>
            ← History
          </button>
          <span>{revision.slice(0, 8)} → Workspace</span>
          {patch.data && (
            <>
              <b className="positive">+{patch.data.additions}</b>
              <b className="negative">−{patch.data.deletions}</b>
            </>
          )}
        </div>
        {!patch.data ? (
          <Pending error={patch.error} />
        ) : !patch.data.rows.length ? (
          <div className="empty">No changes from this revision</div>
        ) : (
          <>
            {patch.data.truncated && (
              <p className="warning hint">
                Large comparison clipped. Showing up to 1,500 rows and 4,096 characters per line.
              </p>
            )}
            <div className="scroll patch">
              <div>
                {patch.data.rows.map((row, i) => {
                  const content = (
                    <>
                      <span>{row.before ?? ''}</span>
                      <span>{row.after ?? ''}</span>
                      <code>
                        {row.type === 'add' ? '+' : row.type === 'remove' ? '−' : ' '} {row.text}
                      </code>
                    </>
                  );
                  return row.after ? (
                    <button
                      className={row.type}
                      key={i}
                      onClick={() => go(path, 'Source', row.after)}
                      title={'Go to line ' + row.after}
                    >
                      {content}
                    </button>
                  ) : (
                    <div className={row.type} key={i}>
                      {content}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    );
  if (!data) return <Pending error={error} />;
  if (!data.length)
    return (
      <div className="empty">
        <HistoryIcon size={32} />
        <h3>No history for this file</h3>
        <span>Open a local Git repository in the desktop app to see file history.</span>
        <button className="small" onClick={() => go(path, 'Source')}>
          View source
        </button>
      </div>
    );
  return (
    <div className="scroll insights">
      <h2>File history</h2>
      <p className="muted">Up to 40 recent commits on the current branch.</p>
      {data.map((c) => (
        <article key={c.hash}>
          <GitCommitHorizontal size={19} />
          <div>
            <h3 className="wrap">{c.subject}</h3>
            <small>
              {c.author} · {new Date(c.date).toLocaleString()}
            </small>
          </div>
          <button className="small" title="Compare with workspace" onClick={() => set(c.hash)}>
            Compare
          </button>
          <button className="small" title="Copy commit hash" onClick={() => copy(c.hash)}>
            {c.hash.slice(0, 8)}
            <Copy size={13} />
          </button>
        </article>
      ))}
    </div>
  );
}

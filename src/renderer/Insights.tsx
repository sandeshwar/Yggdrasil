import type { Location } from './navigation';
import { AskAuri } from './AskAuri';
import { Removal } from './Removal';
import { review } from '../shared/reports/brief';
import type { Gaps } from '../shared/unresolved';
import { useMemo, useRef, useState } from 'react';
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
import { type Detail, type Graph, type Workspace } from '../shared/platform';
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
  const names = new Set<string>();
  const conflicts = new Set<string>();
  for (const dependent of dependents) {
    const name = base(dependent.path);
    if (names.has(name)) conflicts.add(name);
    names.add(name);
  }
  function importName(item: Detail['imports'][number]) {
    if (!item.target) return item.specifier;
    const name = base(item.target);
    if (name.startsWith('__init__.')) return item.target.split('/').slice(-3, -1).join('/') || item.specifier;
    return name.startsWith('index.') ? item.specifier : name;
  }
  const mainAction = view === 'Source' ? 'Map' : 'Source';
  return (
    <aside className="inspector">
      <header className="panel-title">
        <span>Inspector</span>
        {view !== 'Impact' && <AskAuri variant="header" about={path} ask={() => go(path, 'Assist', 1)} />}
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
            {view === 'Impact' ? (
              <button className="small" onClick={() => go(path, 'Map')}>
                <GitFork size={15} />
                Map
              </button>
            ) : view === 'Map' && focus !== path ? (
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
              <span className="clip">{importName(item)}</span>
              <small>
                {item.typeOnly && 'Type · '}
                {item.target ? 'L' + item.line : 'Unresolved'}
              </small>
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
              <span className="clip">{conflicts.has(base(item.path)) ? item.path : base(item.path)}</span>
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
            <div key={i} className="auri-evidence">
              <button
                title={item.name + ' · ' + item.kind}
                className="file-link"
                onClick={() => go(path, 'Source', item.line)}
              >
                <span className="symbol">{item.kind.slice(0, 3)}</span>
                <span className="clip">{item.name}</span>
                <small>L{item.line}</small>
              </button>
              <AskAuri
                about={item.name + ' in ' + path + ' at line ' + item.line}
                ask={() => go(path, 'Assist', item.line)}
              />
            </div>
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

/** Imports that lead nowhere may hide users of this file. */
export function MissingLinks({ gaps, go }: { gaps: Gaps; go: Go }) {
  if (!gaps.possible.length)
    return (
      <p className="muted">
        {number(gaps.total)} {gaps.total === 1 ? 'import' : 'imports'} elsewhere in this workspace could not
        be matched to a file.
      </p>
    );
  return (
    <div className="finding" role="note">
      <h3 className="warning">
        <TriangleAlert size={16} />
        This list may be incomplete
      </h3>
      <p className="muted wrap">These imports could not be matched to a file and may point here.</p>
      {gaps.possible.map((item) => (
        <button
          key={item.path + item.line + item.specifier}
          className="file-link"
          title={item.path}
          onClick={() => go(item.path, 'Source', item.line)}
        >
          <FileCode2 size={15} />
          <span className="clip">
            {item.path} · {item.specifier}
          </span>
          <small>L{item.line}</small>
        </button>
      ))}
    </div>
  );
}

export function Impact({
  citation,
  line,
  workspace,
  excludeTypes,
  setExcludeTypes,
  filters,
  setFilters,
  detail,
  target,
  choose,
  go,
  onMap,
}: {
  detail: Detail | Pick<Detail, 'path'>;
  citation?: number;
  line: number;
  workspace: Workspace;
  excludeTypes: boolean;
  setExcludeTypes: (exclude: boolean) => void;
  filters: Location['impactFilters'];
  setFilters: (filters: NonNullable<Location['impactFilters']>) => void;
  onMap: (map: Graph) => void;
  target?: string;
  choose: () => void;
  go: Go;
}) {
  const path = detail.path;
  const { data, error } = useQuery({ type: 'impact', path, excludeTypes });
  const [inbound, from] = useState('');
  const reverse = useQuery(inbound ? { type: 'trace', excludeTypes, path: inbound, target: path } : null);
  const trace = useQuery(target ? { type: 'trace', excludeTypes, path, target } : null);
  const [max, more] = useState(50);
  const { filter = '', scope = 'all', symbol = '' } = filters ?? {};
  const named = useQuery(symbol ? { type: 'symbolImpact', path, symbol, excludeTypes } : null);
  const field = useRef<HTMLInputElement>(null);
  function jump(group: string) {
    resetList();
    setFilters({ filter: '', scope: group, symbol });
    field.current?.focus({ preventScroll: true });
    field.current?.scrollIntoView({ block: 'center' });
  }
  const result = useMemo(
    () => data && 'language' in detail && review(workspace, detail, data, excludeTypes),
    [workspace, detail, data, excludeTypes],
  );
  function resetList() {
    more(50);
    from('');
  }
  if (!data || !result || !('language' in detail)) return <Pending error={error} />;
  const { findings, brief, tests } = result;
  // The brief and findings describe the file. Only the counts and list narrow.
  const uses = symbol ? (named.data?.affected ?? []) : data.affected;
  const direct = uses.filter((item) => item.depth === 1).length;
  const gaps = (symbol ? named.data : data)?.gaps;
  const likely = uses.filter((item) => tests.has(item.path)).length;
  const declared = ['JavaScript', 'TypeScript'].includes(detail.language)
    ? [...new Set(detail.symbols.map((item) => item.name))].slice(0, 500)
    : [];
  const needle = filter.trim().toLowerCase();
  const visible = uses.filter(
    (item) =>
      (!needle || item.path.toLowerCase().includes(needle)) &&
      (scope === 'all' ||
        (scope === 'direct' && item.depth === 1) ||
        (scope === 'indirect' && item.depth > 1) ||
        (scope === 'tests' && tests.has(item.path))),
  );
  return (
    <div className="scroll insights">
      <div className="spread auri-impact-heading">
        <h2>Change impact</h2>
        <div className="auri-impact-actions">
          <AskAuri
            variant="action"
            about={'the impact of changing ' + path}
            ask={() => go(path, 'Assist', line)}
          />
          <button
            className="small"
            onClick={() =>
              download(
                'impact.json',
                JSON.stringify(
                  { path, indexed: workspace.summary.updated, excludeTypes, ...data, findings },
                  null,
                  2,
                ),
              )
            }
            title="Export the full analysis as JSON"
          >
            Export JSON
          </button>
        </div>
      </div>
      <p className="muted wrap">
        Files that may depend on {symbol ? symbol + ' in ' : ''}
        {base(path)} through indexed imports.
      </p>
      {(declared.length > 0 || symbol) && (
        <label className="impact-types">
          Changing
          <select
            aria-label="Changed declaration"
            value={symbol}
            onChange={(event) => {
              resetList();
              setFilters({ filter, scope, symbol: event.target.value || undefined });
            }}
          >
            <option value="">Anything in this file</option>
            {[...new Set([...(symbol ? [symbol] : []), ...declared])].map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      {symbol && !named.data && (
        <p className={named.error ? 'warning' : 'muted'} role="status">
          {named.error || 'Finding files that use ' + symbol + '…'}
        </p>
      )}
      {workspace.summary.languages.some((lang) => ['TypeScript', 'Vue', 'Svelte'].includes(lang.name)) && (
        <label className="impact-types">
          <input
            type="checkbox"
            checked={!excludeTypes}
            onChange={(event) => {
              resetList();
              setExcludeTypes(!event.target.checked);
            }}
          />
          Include type-only imports and exports
        </label>
      )}
      <div className="stats impact-counts">
        {(
          [
            ['all', 'Affected files', uses.length],
            ['direct', 'Direct', direct],
            ['indirect', 'Indirect', uses.length - direct],
            ['tests', 'Likely tests', likely],
          ] as const
        ).map(([key, label, value]) => (
          <button key={key} disabled={!value} title={'Show ' + label.toLowerCase()} onClick={() => jump(key)}>
            <strong>{number(value)}</strong>
            {label}
          </button>
        ))}
      </div>
      {gaps && <MissingLinks gaps={gaps} go={go} />}
      {(data.truncated || named.data?.truncated) && (
        <p className="warning">Traversal limit reached. Counts or cycle results may be incomplete.</p>
      )}
      <details className="review">
        <summary>Change brief</summary>
        <p className="wrap">{result.guidance}</p>
        {result.areas.length > 0 && (
          <div className="areas">
            <b>Largest groups by folder</b>
            {result.areas.map(([folder, count]) => (
              <div key={folder}>
                <span className="clip" title={folder}>
                  {folder === '.' ? 'Root files' : folder + '/'}
                </span>
                <span>{number(count)}</span>
              </div>
            ))}
          </div>
        )}
        <p className="muted">{result.caveat}</p>
        <div className="spread">
          <small className="muted">{result.scope}</small>
          <button className="small" onClick={() => download('change-review.txt', brief + '\n')}>
            Download brief
          </button>
        </div>
      </details>
      {['JavaScript', 'TypeScript', 'Python'].includes(detail.language) && (
        <Removal path={path} citation={citation} line={line} go={go} />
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
        <p className="muted">No cycle found in the imports checked.</p>
      )}
      {findings.map((f, i) => (
        <div key={i} className="finding">
          <h3 className={f.level === 'warning' ? 'warning' : ''}>{f.title}</h3>
          <p className="muted wrap">{f.description}</p>
          {f.locations.map((l, j) => (
            <div key={j} className="auri-evidence">
              <button onClick={() => go(l.path, 'Source', l.line)} className="file-link">
                <FileCode2 size={15} />
                <span className="clip">{l.path}</span>
                <small>L{l.line}</small>
              </button>
              <AskAuri about={l.path + ' at line ' + l.line} ask={() => go(l.path, 'Assist', l.line)} />
            </div>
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
      <h3 id="affected-files">Affected files</h3>
      {uses.length > 0 && (
        <div className="affected-filter">
          <input
            ref={field}
            aria-label="Filter affected files"
            type="search"
            placeholder="Filter by path"
            value={filter}
            onChange={(event) => {
              resetList();
              setFilters({ filter: event.target.value, scope, symbol });
            }}
          />
          <select
            aria-label="Dependency group"
            value={scope}
            onChange={(event) => {
              resetList();
              setFilters({ filter, scope: event.target.value, symbol });
            }}
          >
            <option value="all">All files ({uses.length})</option>
            <option value="direct">Direct ({direct})</option>
            <option value="indirect">Indirect ({uses.length - direct})</option>
            <option value="tests">Likely tests ({likely})</option>
          </select>
          <span role="status">
            {number(visible.length)} {visible.length === 1 ? 'match' : 'matches'}
          </span>
        </div>
      )}
      {!visible.length && (!symbol || named.data) && (
        <p className="muted">
          {uses.length
            ? 'No matching files. Try another path or group.'
            : 'No dependents found in the imports checked.'}
        </p>
      )}
      {visible.slice(0, max).map(({ path: other, depth }) => (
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
      {visible.length > max && (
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
      <p className="muted">Up to 40 local revisions at this path on the current branch.</p>
      {data.some((change) => change.reducedWindow) && (
        <p className="warning">Git retried with a shorter history window.</p>
      )}
      {data.some((change) => change.shallowSnapshot) && (
        <p className="warning">This checkout is shallow. Earlier changes may be missing.</p>
      )}
      {data.map((c) => (
        <article key={c.hash}>
          <GitCommitHorizontal size={19} />
          <div>
            <h3 className="wrap">{c.shallowSnapshot ? 'Snapshot at the history boundary' : c.subject}</h3>
            <small>
              {c.deleted && 'File deleted · '}
              {c.shallowSnapshot ? 'This commit may not have changed the file' : c.author}
              {' · '}
              {new Date(c.date).toLocaleString()}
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

import { workspaceSession } from '../session';
import type { IncidentInput } from '../assistant/failure';
import { useContext, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Download,
  Focus,
  MessageSquareText,
  RotateCcw,
} from 'lucide-react';
import type { Entity, KnowledgeQuery, KnowledgeResult, Relation } from '../../shared/knowledge';
import { focused } from '../../shared/knowledge/focus';
import type { Workspace } from '../../shared/platform';
import { api, base, download, IndexRevision, type Go, number, Pending, useQuery } from '../ui';
import { Recorded, recordedActive } from './Recorded';
import { activeValues, suspendTrace } from './captures';
import { DataFlow } from './DataFlow';
import './flow.css';
import { LiveDebugger } from '../debugger/LiveDebugger';

interface Props {
  detail: { path: string; language?: string };
  workspace?: Workspace;
  ask?: (path: string, line: number, incident: IncidentInput) => void;
  go: Go;
  line: number;
  symbol?: string;
}

export function Flow({ detail, go, line, symbol, workspace, ask }: Props) {
  return (
    <Investigation
      workspace={workspace}
      ask={ask}
      key={detail.path + '\0' + line}
      detail={detail}
      go={go}
      line={line}
      symbol={symbol}
    />
  );
}

function uniqueDeclaration(choices: Entity[], node: Entity) {
  const matches = choices.filter(
    (item) =>
      item.kind === node.kind &&
      item.label === node.label &&
      item.category === node.category &&
      item.container === node.container,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function Investigation({ detail, go, line, symbol, workspace, ask }: Props) {
  const session = workspace ? workspaceSession(workspace) : detail;
  const bridge = workspace && workspace.id !== 'demo' ? api()?.debugger : undefined;
  const [live, setLive] = useState(false);
  const [recorded, setRecorded] = useState(() => recordedActive(session));
  const [values, setValues] = useState(() => !recorded && activeValues.has(session));
  function showValues(show: boolean) {
    setLive(false);
    if (show) {
      activeValues.add(session);
      setRecorded(false);
      suspendTrace(session);
    } else activeValues.delete(session);
    setValues(show);
  }
  function showGraph(show: boolean) {
    showValues(false);
    setRecorded(false);
    suspendTrace(session);
    setGraph(show);
  }
  const [direction, setDirection] = useState<'in' | 'out'>('out');
  const [depth, setDepth] = useState(2);
  const revision = useContext(IndexRevision);
  const [entry, setEntry] = useState<{ node: Entity; revision: typeof revision; unique: boolean }>();
  const [graph, setGraph] = useState(false);
  const path = detail.path;
  const request: KnowledgeQuery = {
    type: 'knowledge',
    path,
    line,
    symbol,
    depth,
    direction,
    semantic: detail.language === 'TypeScript' || detail.language === 'JavaScript',
  };
  // The debugger and recorded viewer can stay mounted while file detail reloads.
  const loading = detail.language === undefined;
  const { data, error } = useQuery(loading || recorded || values || live ? null : request);
  const incoming = direction === 'in';
  const choices = useMemo(
    () => data?.nodes.filter((item) => item.path === path && (item.kind === 'file' || item.callable)) ?? [],
    [data, path],
  );
  // Callable IDs contain source offsets. An insertion can give the old ID to
  // an unrelated function. A rename can also leave a previously ambiguous
  // name with a single match. Require uniqueness in both snapshots.
  const selected = useMemo(() => {
    if (!entry) return;
    const { node } = entry;
    if (revision === entry.revision) return choices.find((item) => item.id === node.id);
    if (entry.unique) return uniqueDeclaration(choices, node);
  }, [choices, entry, revision]);
  const needsSelection = !!data && !!entry && !selected;
  const snapshot = useMemo(() => {
    if (!data || !entry) return data;
    const target = selected ?? choices.find((item) => item.kind === 'file');
    return target ? focused(data, { type: 'knowledge', path, depth, direction, symbol: target.id }) : data;
  }, [data, path, depth, direction, choices, selected, entry]);
  const nodes = useMemo(() => new Map(snapshot?.nodes.map((node) => [node.id, node])), [snapshot]);
  const root = snapshot && nodes.get(snapshot.root);
  if (loading && !live && !recorded) return <Pending />;
  const calls = snapshot
    ? snapshot.mode === 'calls'
    : ['JavaScript', 'TypeScript', 'Python', 'Go'].includes(detail.language ?? '');
  function focus(node: Entity) {
    if (node.path === path) setEntry({ node, revision, unique: !!uniqueDeclaration(choices, node) });
    else go(node.path, 'Flow', node.line, node.id);
  }
  return (
    <section className="flow scroll" aria-label="Execution flow">
      <header>
        <div className="flow-tabs">
          <button aria-pressed={!live && !recorded && !values && !graph} onClick={() => showGraph(false)}>
            {calls ? 'Call tree' : 'Import tree'}
          </button>
          <button aria-pressed={!live && !recorded && !values && graph} onClick={() => showGraph(true)}>
            Knowledge graph
          </button>
          <button aria-pressed={values} onClick={() => showValues(true)}>
            Data flow
          </button>
          <button
            aria-pressed={recorded}
            onClick={() => {
              showValues(false);
              setRecorded(true);
            }}
          >
            Recorded trace
          </button>
          {bridge && (
            <button
              aria-pressed={live}
              onClick={() => {
                showGraph(false);
                setLive(true);
              }}
            >
              Live debugger
            </button>
          )}
        </div>
        {!live && !recorded && !values && (
          <button
            className="small"
            disabled={!snapshot}
            title="Export this graph, including source paths and labels"
            onClick={() =>
              download(
                'knowledge.json',
                JSON.stringify({ query: { ...request, symbol: root?.id }, ...snapshot }, null, 2),
              )
            }
          >
            <Download size={14} />
            JSON
          </button>
        )}
      </header>
      {live && workspace && bridge ? (
        <LiveDebugger ask={ask} workspace={workspace.id} bridge={bridge} initial={{ path, line }} go={go} />
      ) : values ? (
        <DataFlow path={path} line={line} go={go} />
      ) : recorded ? (
        <Recorded session={session} go={go} ask={ask} />
      ) : (
        <>
          <div className="flow-controls">
            {calls && !graph && (
              <label className="flow-entry">
                Entry point
                <select
                  disabled={!snapshot}
                  value={root?.id ?? ''}
                  onChange={(event) => {
                    const node = nodes.get(event.target.value);
                    if (node) focus(node);
                  }}
                >
                  {choices.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.kind === 'file' ? 'Module scope' : item.label} · L{item.line}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Direction
              <select
                aria-label="Direction"
                value={direction}
                onChange={(event) => setDirection(event.target.value === 'in' ? 'in' : 'out')}
              >
                <option value="out">{calls ? 'Callees' : 'Imports'}</option>
                <option value="in">{calls ? 'Callers' : 'Imported by'}</option>
              </select>
            </label>
            <label>
              Flow depth
              <select value={depth} onChange={(event) => setDepth(+event.target.value)}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'level' : 'levels'}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!snapshot || !root ? (
            <Pending error={error} />
          ) : (
            <>
              {needsSelection && (
                <p role="status" className="flow-note warning">
                  The previous entry point could not be identified after refresh. Choose an entry point.
                </p>
              )}
              <p className="flow-note">
                {snapshot.notice ??
                  (calls
                    ? 'Static links in source order. Runtime order, conditional branches and dynamic dispatch may differ.'
                    : 'Indexed file dependencies. Symbol-level call tracing is available for JavaScript, TypeScript, Python and Go implementations.')}
              </p>
              {snapshot.truncated && (
                <p className="flow-note warning">
                  Partial result. The index or analysis reached a limit. Narrow the scope or focus a branch.
                </p>
              )}
              {graph ? (
                <Relations snapshot={snapshot} nodes={nodes} go={go} />
              ) : (
                <Tree
                  key={JSON.stringify([root.id, depth, direction])}
                  root={root}
                  snapshot={snapshot}
                  nodes={nodes}
                  go={go}
                  incoming={incoming}
                  focus={focus}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

// Keep the source anchor of the evidence, including when the tree is
// reversed. Auri receives a workspace location only. Nothing is sent here.
function AskAt({
  site,
  go,
  full = false,
}: {
  site: Pick<Relation, 'path' | 'line' | 'label'>;
  go: Go;
  full?: boolean;
}) {
  const title = 'Ask Auri about ' + site.label + ' at ' + site.path + ':' + site.line;
  return (
    <button
      className={full ? 'small flow-ask' : 'icon flow-ask'}
      title={title}
      aria-label={full ? undefined : title}
      onClick={() => go(site.path, 'Assist', site.line)}
    >
      <MessageSquareText size={15} />
      {full && 'Ask Auri'}
    </button>
  );
}

type ViewProps = { snapshot: KnowledgeResult; nodes: Map<string, Entity>; go: Go };
type TreeProps = ViewProps & { root: Entity; incoming: boolean; focus: (node: Entity) => void };

function Tree({ snapshot, nodes, go, root, incoming, focus }: TreeProps) {
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const { steps, edges, unresolved } = snapshot;
  const visible = new Set([root.id]);
  let hiddenAfter = Infinity;
  function toggle(index: number) {
    const next = new Set(collapsed);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    setCollapsed(next);
  }
  const rows = steps.map(({ edge, depth, revisit }, i) => {
    if (depth > hiddenAfter) return null;
    hiddenAfter = collapsed.has(i) ? depth : Infinity;
    const link = edges[edge];
    const item = nodes.get(incoming ? link.from : link.to)!;
    visible.add(item.id);
    const children = steps[i + 1]?.depth > depth;
    return (
      <li key={i} data-level={depth}>
        <span className="flow-elbow" aria-hidden="true" />
        {children ? (
          <button
            className="flow-toggle"
            aria-label={'Toggle ' + item.label}
            aria-expanded={!collapsed.has(i)}
            onClick={() => toggle(i)}
          >
            {collapsed.has(i) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
          </button>
        ) : (
          <span className="flow-leaf">{incoming ? <ArrowLeft size={14} /> : <ArrowRight size={14} />}</span>
        )}
        <button
          className="flow-target"
          title={'Open ' + item.path + ' at line ' + item.line}
          onClick={() => go(item.path, 'Source', item.line)}
        >
          <span className="clip">{item.label}</span>
          <small className="clip">
            {item.path} · L{item.line}
          </small>
        </button>
        {revisit && (
          <span
            className="flow-revisit"
            title={
              revisit === 'cycle'
                ? 'This branch returns to an earlier entry'
                : 'Already expanded in this tree'
            }
          >
            {revisit === 'cycle' && <RotateCcw size={12} />}
            {revisit}
          </span>
        )}
        <Site relation={link} go={go} />
        <AskAt site={link} go={go} />
        <button className="icon" title={'Focus on ' + item.label} onClick={() => focus(item)}>
          <Focus size={15} />
        </button>
      </li>
    );
  });
  const missing = incoming ? [] : unresolved.filter((site) => visible.has(site.from));
  return (
    <>
      <div className="flow-root">
        <button
          className="flow-target"
          title={'Open ' + root.path}
          onClick={() => go(root.path, 'Source', root.line)}
        >
          <span className="clip">
            {root.kind === 'file' && snapshot.mode === 'calls' ? 'Module scope' : root.label}
          </span>
          <small className="clip">
            {root.path} · L{root.line}
          </small>
        </button>
        <span>
          {number(steps.length)} {steps.length === 1 ? 'link' : 'links'}
        </span>
        <AskAt site={root} go={go} full />
      </div>
      <ol className="flow-tree">{rows}</ol>
      {!steps.length && (
        <p className="flow-note">
          No {incoming ? 'incoming' : 'outgoing'} {snapshot.mode === 'calls' ? 'calls' : 'imports'} resolved
          in this scope. Try a different entry or direction.
        </p>
      )}
      {!!missing.length && (
        <details className="flow-missing">
          <summary>
            Unresolved call sites <em>{number(missing.length)}</em>
          </summary>
          <p className="flow-note">
            These calls could be external, dynamic or beyond the loaded files. Open a site to inspect it.
          </p>
          {missing.slice(0, 60).map((site, i) => (
            <div className="flow-unresolved" key={i}>
              <button
                className="file-link"
                title={site.path}
                onClick={() => go(site.path, 'Source', site.line)}
              >
                <span className="clip">{site.label}</span>
                <small>
                  {base(site.path)} · L{site.line}
                </small>
              </button>
              <AskAt site={site} go={go} />
            </div>
          ))}
          {missing.length > 60 && (
            <p className="flow-note">Showing 60. The JSON export includes all recorded sites.</p>
          )}
        </details>
      )}
    </>
  );
}

function Site({ relation, go }: { relation: Relation; go: Go }) {
  return (
    <button
      className="flow-site"
      onClick={() => go(relation.path, 'Source', relation.line)}
      title={'Open ' + relation.label + ' in ' + relation.path + ' at line ' + relation.line}
    >
      <span>
        {relation.kind === 'imports' && relation.typeOnly
          ? 'type import'
          : relation.kind === 'types'
            ? 'uses type'
            : relation.kind}
      </span>{' '}
      L{relation.line}
    </button>
  );
}

function symbolName(node: Entity) {
  if (!node.container) return node.label;
  return node.container + '.' + (node.category === 'constructor' ? 'constructor' : node.label);
}

function Relations({ snapshot, nodes, go }: ViewProps) {
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState('');
  const [selection, select] = useState('');
  const focused = nodes.get(selection);
  function follow(id: string) {
    select(id);
    setKind('');
    setFilter('');
    setPage(80);
  }
  const [page, setPage] = useState(80);
  const needle = filter.trim().toLowerCase();
  const shown = snapshot.edges.filter((relation) => {
    if (focused && focused.id !== relation.from && focused.id !== relation.to) return false;
    if (kind && relation.kind !== kind) return false;
    if (!needle) return true;
    const from = nodes.get(relation.from)!;
    const to = nodes.get(relation.to)!;
    return [symbolName(from), symbolName(to), relation.label, from.path, to.path].some((s) =>
      s.toLowerCase().includes(needle),
    );
  });
  function label(id: string) {
    const node = nodes.get(id)!;
    return (
      <button
        className="flow-target"
        title={node.path + ' · L' + node.line}
        onClick={() => go(node.path, 'Source', node.line)}
      >
        <span className="clip">{symbolName(node)}</span>
        <small className="clip">{node.kind === 'file' ? node.path : node.path + ' · L' + node.line}</small>
      </button>
    );
  }
  return (
    <div className="flow-graph">
      <div className="spread">
        <h3>Local graph</h3>
        <AskAt site={nodes.get(snapshot.root)!} go={go} full />
      </div>
      <p className="flow-note">
        {number(snapshot.nodes.filter((n) => n.kind === 'file').length)} files ·{' '}
        {number(snapshot.nodes.filter((n) => n.kind === 'symbol').length)} symbols ·{' '}
        {number(snapshot.edges.length)} relationships
      </p>
      {snapshot.compiler && (
        <p className="flow-note">
          TypeScript {snapshot.compiler.version} · {number(snapshot.compiler.files)} source{' '}
          {snapshot.compiler.files === 1 ? 'file' : 'files'}
          {snapshot.compiler.cache === 'reused' && ' · Reused verified index entries'}
          {snapshot.compiler.cache === 'stored' && ' · Saved to the local index'}
        </p>
      )}
      {focused && (
        <div className="flow-picked">
          <span>Links for</span>
          {label(focused.id)}
          <button className="small" onClick={() => follow('')}>
            Show all links
          </button>
        </div>
      )}
      <div className="flow-controls">
        <input
          type="search"
          value={filter}
          placeholder="Filter by symbol or path"
          aria-label="Filter graph"
          onChange={(e) => {
            setFilter(e.target.value);
            setPage(80);
          }}
        />
        <select
          aria-label="Relationship"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setPage(80);
          }}
        >
          <option value="">All relationships</option>
          {['defines', 'imports', 'calls', 'constructs', 'renders'].map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
          {snapshot.compiler && (
            <optgroup label="TypeScript">
              {['extends', 'implements', 'overrides', 'contains', 'types', 'references', 'writes'].map(
                (k) => (
                  <option key={k} value={k}>
                    {k === 'types' ? 'uses type' : k}
                  </option>
                ),
              )}
            </optgroup>
          )}
        </select>
      </div>
      <p className="flow-note" role="status">
        {number(shown.length)} matching links
      </p>
      {shown.slice(0, page).map((relation, i) => {
        const next = nodes.get(relation.to === focused?.id ? relation.from : relation.to)!;
        const title = 'Show links for ' + symbolName(next) + ' at ' + next.path + ':' + next.line;
        return (
          <div key={i} className="flow-relation">
            {label(relation.from)}
            <Site relation={relation} go={go} />
            <ArrowRight size={14} />
            {label(relation.to)}
            <button className="icon" aria-label={title} title={title} onClick={() => follow(next.id)}>
              <Focus size={15} />
            </button>
            <AskAt site={relation} go={go} />
          </div>
        );
      })}
      {shown.length > page && (
        <button className="small" onClick={() => setPage(page + 80)}>
          Show more
        </button>
      )}
    </div>
  );
}

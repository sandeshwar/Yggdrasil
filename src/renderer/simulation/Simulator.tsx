import { useState } from 'react';
import { ArrowRight, ArrowUpRight, CornerDownLeft, Download, GitBranch, Plus, X } from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import type { ChangeKind, PlanEdit, PlanResult, PlanQuery } from '../../shared/simulation';
import { download, number, Pending, useQuery, type Go } from '../ui';
import './simulation.css';

const plans = new WeakMap<Workspace, PlanQuery>();
const kinds: Record<ChangeKind, string> = {
  move: 'Move or rename file',
  moveFolder: 'Move folder',
  delete: 'Delete file',
  add: 'Add dependency',
  remove: 'Remove dependency',
  forbid: 'Forbid imports',
};
const metricLabels = {
  files: 'Files',
  links: 'Dependencies',
  crossings: 'Cross-folder links',
  cycles: 'Cyclic groups',
  violations: 'Boundary violations',
};
function Results({ data, go, stage }: { data: PlanResult; go: Go; stage: (path: string) => void }) {
  const max = Math.max(1, ...data.hubs.map((h) => h.incoming));
  const jump = (path: string, line = 1) => (
    <button
      type="button"
      title={'Open ' + path}
      className="sim-file"
      onClick={() => go(path, 'Source', line)}
    >
      {path}
      {line > 1 ? ' · L' + line : ''}
      <ArrowUpRight size={13} />
    </button>
  );
  return (
    <>
      {data.partial && (
        <p className="warning" role="status">
          Partial graph · Some files or imports exceeded the analysis limit. Open a smaller workspace to check
          the missing paths.
        </p>
      )}
      <div className="sim-metrics">
        {(Object.keys(metricLabels) as Array<keyof typeof metricLabels>).map((key) => {
          const before = data.before[key],
            after = data.after[key];
          return (
            <div key={key}>
              <small>{metricLabels[key]}</small>
              <div>
                {number(before)} <ArrowRight size={15} />{' '}
                <b className={after !== before ? 'sim-accent' : ''}>{number(after)}</b>
              </div>
            </div>
          );
        })}
      </div>
      <div className="sim-columns">
        <section>
          <h3>Impact</h3>
          {data.introduced > 0 && (
            <p className="warning">
              Review new cycles before merging. Check whether a shared type or interface can break the reverse
              dependency.
            </p>
          )}
          {data.after.violations > data.before.violations && (
            <p className="warning">
              This plan increases forbidden imports. Route those calls through an allowed module or revise the
              move.
            </p>
          )}
          {data.moved > 0 && data.totalFindings > 0 && (
            <p>
              Check imports in their original files below. Test paths can also depend on the moved code
              indirectly.
            </p>
          )}
          <p>
            {number(data.affected)} changed files and possible dependents · {number(data.totalTests)} possible
            tests
          </p>
          {data.totalTests > 0 && (
            <details>
              <summary>Suggested tests · {data.tests.length} shown</summary>
              {data.tests.map((t) => (
                <div key={t}>{jump(t)}</div>
              ))}
            </details>
          )}
          {data.moved > 0 && (
            <details open>
              <summary>
                Path changes · {data.moves.length} of {number(data.moved)}
              </summary>
              {data.moves.map((m) => (
                <div key={m.path} className="sim-entry">
                  {jump(m.path)} <ArrowRight size={14} /> <code>{m.destination || 'Deleted'}</code>
                </div>
              ))}
            </details>
          )}
          <h3>Import review · {number(data.totalFindings)}</h3>
          {!data.totalFindings && (
            <p>
              No affected imports detected in this graph. Add a change above or use a file from the dependency
              ranking.
            </p>
          )}
          {data.totalFindings > data.findings.length && (
            <p>Showing the first {data.findings.length} import sites.</p>
          )}
          {data.findings.map((item, i) => (
            <article key={i}>
              <div className="sim-entry">
                <b>{item.reason}</b>
                <button className="small" onClick={() => go(item.path, 'Assist', item.line)}>
                  Ask Auri
                </button>
              </div>
              <div className="sim-entry">
                {jump(item.path, item.line)} <ArrowRight size={14} /> {jump(item.target)}
              </div>
            </article>
          ))}
          <h3>Cyclic groups · {number(data.after.cycles)}</h3>
          <p>
            {number(data.introduced)} new or regrouped · {number(data.removed)} gone or regrouped. Groups
            contain mutually reachable files.
          </p>
          {data.cycles.map((c) => (
            <details key={c.paths[0]}>
              <summary>
                {c.introduced ? 'New group' : 'Existing group'} · {number(c.count)} files · {c.paths[0]}
              </summary>
              {c.paths.map((path) => (
                <div key={path}>{jump(path)}</div>
              ))}
              {c.paths.length < c.count && <small>First {c.paths.length} files shown.</small>}
            </details>
          ))}
          {data.after.cycles > data.cycles.length && <p>Showing the first {data.cycles.length} groups.</p>}
        </section>
        <section>
          <h3>Dependency ranking</h3>
          <p>
            In counts direct importers. Out counts dependencies. Select a file to plan a change using its
            original path.
          </p>
          <div className="sim-rank">
            <span>Projected path</span>
            <span>In</span>
            <span>Out</span>
            <span>Δ In</span>
          </div>
          {data.hubs.map((h) => (
            <button
              key={h.path}
              className="sim-rank"
              title={'Use ' + h.path + ' in change'}
              onClick={() => stage(h.path)}
            >
              <span>
                <span className="clip">{h.destination}</span>
                <i style={{ width: (100 * h.incoming) / max + '%' }} />
              </span>
              <span>{number(h.incoming)}</span>
              <span>{number(h.outgoing)}</span>
              <span className={h.delta ? 'sim-accent' : ''}>
                {h.delta > 0 ? '+' : ''}
                {h.delta || '–'}
              </span>
            </button>
          ))}
          {!data.hubs.length && <p>No resolved import links in this sample.</p>}
        </section>
      </div>
    </>
  );
}

export function Simulator({ workspace, path, go }: { workspace: Workspace; path: string; go: Go }) {
  const [plan, setPlan] = useState<PlanQuery>(
    () => plans.get(workspace) ?? { type: 'simulation', edits: [], excludeTypes: false },
  );
  const { data, error } = useQuery(plan);
  const [kind, change] = useState<ChangeKind>('move');
  const [from, source] = useState(path);
  const [to, destination] = useState('');
  const [focused, focus] = useState('');
  const folder = kind === 'moveFolder',
    needsTarget = kind !== 'delete';
  const search = focused === 'from' ? from : to;
  const matches = useQuery(
    focused && search.trim() && search.length <= 256
      ? { type: 'search', mode: 'files', query: search }
      : null,
    160,
  ).data;
  function update(edits: PlanEdit[], excludeTypes = plan.excludeTypes) {
    const next = { ...plan, edits, excludeTypes };
    plans.set(workspace, next);
    setPlan(next);
  }
  const canAdd =
    !!from.trim() && (!needsTarget || (!!to.trim() && from.trim() !== to.trim())) && plan.edits.length < 24;
  return (
    <div className="sim scroll">
      <div className="sim-heading">
        <h2>
          <GitBranch size={18} /> Refactoring simulator
        </h2>
        <label>
          <input
            type="checkbox"
            checked={plan.excludeTypes}
            onChange={(e) => update(plan.edits, e.target.checked)}
          />{' '}
          Exclude type-only imports
        </label>
        <button
          className="small"
          disabled={!data}
          onClick={() =>
            download('refactoring-plan.json', JSON.stringify({ version: 1, plan, analysis: data }, null, 2))
          }
        >
          <Download size={14} /> Export JSON
        </button>
      </div>
      <p>
        Plan using original workspace paths. Moves assume imports are updated. The graph covers resolved local
        imports. No files are changed.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (canAdd) {
            update([...plan.edits, { kind, from: from.trim(), to: needsTarget ? to.trim() : '' }]);
            destination('');
          }
        }}
      >
        <label>
          Operation
          <select
            aria-label="Operation"
            value={kind}
            onChange={(e) => {
              change(e.target.value as ChangeKind);
              destination('');
            }}
          >
            {Object.entries(kinds).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          {folder ? 'Original folder' : kind === 'forbid' ? 'Importing folder or file' : 'Original file'}
          <input
            value={from}
            onChange={(e) => source(e.target.value)}
            onFocus={() => focus('from')}
            onBlur={() => focus('')}
            list="sim-files"
            maxLength={1024}
            placeholder={folder ? 'src/components' : 'src/App.tsx'}
          />
        </label>
        {needsTarget && (
          <label>
            {kind === 'move' || folder
              ? 'New path'
              : kind === 'forbid'
                ? 'Restricted folder or file'
                : 'Imported file'}
            <input
              value={to}
              maxLength={1024}
              onChange={(e) => destination(e.target.value)}
              onFocus={() => focus('to')}
              onBlur={() => focus('')}
              list="sim-files"
              placeholder={folder ? 'src/ui' : kind === 'move' ? 'src/Root.tsx' : 'src/utils.ts'}
            />
          </label>
        )}
        <datalist id="sim-files">
          {matches?.slice(0, 12).map((m) => (
            <option key={m.path} value={m.path} />
          ))}
        </datalist>
        <button className="primary" disabled={!canAdd}>
          <Plus size={16} /> Add to plan
        </button>
      </form>
      {plan.edits.length > 0 && (
        <div className="sim-plan">
          <div className="sim-entry">
            <b>Proposed changes · {plan.edits.length}/24</b>
            <button className="small" onClick={() => update([])}>
              Reset plan
            </button>
          </div>
          {plan.edits.map((edit, i) => (
            <div className="sim-entry" key={i}>
              <span>{kinds[edit.kind]}</span>
              <code>{edit.from}</code>
              {edit.to && (
                <>
                  <ArrowRight size={14} />
                  <code>{edit.to}</code>
                </>
              )}
              <button
                className="icon"
                title={'Edit change ' + (i + 1)}
                onClick={() => {
                  source(edit.from);
                  destination(edit.to);
                  change(edit.kind);
                  update(plan.edits.filter((_, j) => i !== j));
                }}
              >
                <CornerDownLeft size={15} />
              </button>
              <button
                className="icon"
                title={'Remove change ' + (i + 1)}
                onClick={() => update(plan.edits.filter((_, j) => i !== j))}
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
      {error ? (
        <p role="alert" className="warning">
          {error}
        </p>
      ) : data ? (
        <Results
          data={data}
          go={go}
          stage={(p) => {
            source(p);
            document.querySelector('.sim form input')?.scrollIntoView({ block: 'center' });
          }}
        />
      ) : (
        <Pending />
      )}
    </div>
  );
}

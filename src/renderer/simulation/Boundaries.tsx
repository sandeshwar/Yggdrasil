import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Download, FolderOpen, ShieldCheck, X } from 'lucide-react';
import {
  parseBoundaries,
  policyLimit,
  type BoundaryPolicy,
  type BoundaryRule,
} from '../../shared/boundaries';
import type { Workspace } from '../../shared/platform';
import { download, message, number, Pending, useQuery, type Go } from '../ui';
import './simulation.css';

const policies = new WeakMap<Workspace, BoundaryPolicy>();
export default function Boundaries({ workspace, go }: { workspace: Workspace; go: Go }) {
  const [policy, setPolicy] = useState(() => policies.get(workspace));
  const [error, warn] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef(0);
  useEffect(
    () => () => {
      pending.current++;
    },
    [],
  );
  const query = useQuery(policy ? { type: 'boundaries', policy } : null);
  const report = query.data;
  function replace(next?: BoundaryPolicy) {
    pending.current++;
    if (next) policies.set(workspace, next);
    else policies.delete(workspace);
    setPolicy(next);
    warn('');
  }
  async function load(file: File) {
    const request = ++pending.current;
    try {
      if (file.size > policyLimit) throw new Error('Choose a policy up to 64 KiB.');
      const next = parseBoundaries(await file.text());
      if (request === pending.current) replace(next);
    } catch (e) {
      if (request === pending.current) warn(message(e));
    }
  }
  function add(form: HTMLFormElement) {
    const data = new FormData(form);
    const rule: BoundaryRule = {
      id: String(data.get('id')).trim(),
      from: String(data.get('from')).trim(),
      to: String(data.get('to')).trim(),
      severity: data.get('severity') === 'warning' ? 'warning' : 'error',
      excludeTypes: data.has('excludeTypes'),
    };
    try {
      if (policy?.rules.some((r) => r.id === rule.id)) throw new Error('This ID is already in use.');
      if (rule.from === rule.to) throw new Error('Use distinct source and target paths.');
      replace(parseBoundaries(JSON.stringify({ version: 1, rules: [...(policy?.rules ?? []), rule] })));
      form.reset();
    } catch (e) {
      warn(message(e));
    }
  }
  function remove(id: string) {
    const rules = policy!.rules.filter((rule) => rule.id !== id);
    replace(rules.length ? { version: 1, rules } : undefined);
  }
  return (
    <section className="sim scroll" aria-label="Architecture boundaries">
      <div className="sim-heading">
        <h2>
          <ShieldCheck size={18} />
          Import boundaries
        </h2>
        <input
          ref={picker}
          type="file"
          hidden
          aria-label="Boundary policy file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void load(file);
          }}
        />
        <button className="small" onClick={() => picker.current?.click()}>
          <FolderOpen size={14} />
          {policy ? 'Replace policy' : 'Import policy'}
        </button>
        {policy && (
          <button className="small" onClick={() => download('boundaries.json', JSON.stringify(policy))}>
            <Download size={14} />
            Export policy
          </button>
        )}
      </div>
      <p>
        Forbid direct imports between files or folders. Enter paths relative to this workspace. Checks cover
        resolved imports in the index. Export rules to reuse them in another session.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          add(event.currentTarget);
        }}
      >
        <label>
          Rule ID
          <input name="id" placeholder="ui-to-data" required maxLength={64} pattern="[a-zA-Z0-9_.\-]+" />
        </label>
        <label>
          From
          <input name="from" required maxLength={512} placeholder="src/ui" />
        </label>
        <label>
          To
          <input name="to" required maxLength={512} placeholder="src/data" />
        </label>
        <label>
          Severity
          <select name="severity">
            <option value="error">Error</option>
            <option value="warning">Warning</option>
          </select>
        </label>
        <label className="boundary-types">
          <input type="checkbox" name="excludeTypes" />
          Skip type-only imports
        </label>
        <button type="submit" className="small" disabled={policy?.rules.length === 64}>
          Add rule
        </button>
      </form>
      {error && (
        <p role="alert" className="warning">
          {error}
          {policy ? ' Previous rules remain active.' : ''}
        </p>
      )}
      {policy && (
        <div className="sim-plan">
          {policy.rules.map((rule, i) => (
            <div className="sim-entry" key={rule.id}>
              <b>{rule.id}</b>
              <span>{rule.from}</span>
              <ArrowRight size={14} />
              <span>{rule.to}</span>
              <span>
                {rule.severity ?? 'error'}
                {rule.excludeTypes ? ' · skip type-only' : ''}
              </span>
              {rule.allow?.length ? <span>Allow {rule.allow.join(', ')}</span> : null}
              {report && (
                <span>
                  {number(report.rules[i].violations)} flagged · {number(report.rules[i].allowed)} allowed
                </span>
              )}
              <button className="icon" aria-label={'Remove rule ' + rule.id} onClick={() => remove(rule.id)}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {policy &&
        (report ? (
          <div>
            <div className="sim-heading">
              <h2 role="status">
                {report.partial
                  ? 'Incomplete check'
                  : report.errors
                    ? 'Errors found'
                    : report.warnings
                      ? 'Warnings found'
                      : 'No violations found'}
              </h2>
              <button
                className="small"
                onClick={() => download('boundary-report.json', JSON.stringify(report, null, 2))}
              >
                <Download size={14} />
                Export report
              </button>
            </div>
            <p>
              {number(report.files)} files · {number(report.imports)} resolved imports ·{' '}
              {number(report.errors)} errors · {number(report.warnings)} warnings
            </p>
            {report.partial && (
              <p className="warning">
                Check index warnings, path spelling and analysis limits. Narrow the workspace if needed.
              </p>
            )}
            {!!report.missing.length && (
              <p className="warning">No indexed files match {report.missing.join(', ')}.</p>
            )}
            {report.findings.map((item, i) => (
              <article key={i} className="sim-entry">
                <strong>
                  {item.id} · {item.severity}
                </strong>
                <button className="sim-file" onClick={() => go(item.from, 'Source', item.line)}>
                  {item.from} · L{item.line}
                </button>
                <ArrowRight size={14} />
                <button className="sim-file" onClick={() => go(item.to, 'Source', 1)}>
                  {item.to}
                </button>
                {item.typeOnly && <span>Type only</span>}
                <button className="small" onClick={() => go(item.from, 'Assist', item.line)}>
                  Ask Auri
                </button>
              </article>
            ))}
            {report.errors + report.warnings > report.findings.length && (
              <p>
                Showing the first {number(report.findings.length)} findings. Counts include all checked links.
              </p>
            )}
          </div>
        ) : (
          <Pending error={query.error} />
        ))}
      <details>
        <summary>Use this policy in CI</summary>
        <p>
          Export the policy and keep it in a trusted location. From a built Yggdrasil checkout, run{' '}
          <code>node scripts/boundaries.mjs /path/to/project boundaries.json</code>. An error exits with 1.
          Invalid input or an incomplete scan exits with 2.
        </p>
      </details>
    </section>
  );
}

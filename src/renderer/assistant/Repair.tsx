import { configured, completionBody } from '../../shared/model';
import { Play } from 'lucide-react';
import type { Connection } from '../../shared/assistant';
import { attemptLimit, repairMessages, type RepairLog, type Scope } from '../../shared/diagnosis';
import { projectExclusions, suites, type ProjectChecks, type Suite } from '../../shared/projectChecks';
import type { RepairLead } from './Investigation';
import { TestBuilder, type TestDraft } from './TestBuilder';
import { probeLimit, type VerificationOutcome } from '../../shared/verification';
import { useState, useRef, useEffect } from 'react';

export type RepairDraft = { attempts: number; probe: string; guard: string; builder?: TestDraft };

export function RepairForm({
  draft,
  update,
  reproduce,
  lead,
  files,
  report,
  connection,
  submit,
  original,
  test,
}: {
  draft: RepairDraft;
  update: (changes: Partial<RepairDraft>) => void;
  reproduce?: boolean;
  lead?: RepairLead;
  files: Scope[];
  report: string;
  connection: Connection;
  submit: (attempts: number) => void;
  original?: VerificationOutcome;
  test: () => void;
}) {
  const { attempts, probe, guard, builder } = draft;
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!reproduce || !panel.current) return;
    const target = panel.current;
    target.open = true;
    const builder = target.querySelector('details');
    if (builder) builder.open = true;
    const id = requestAnimationFrame(() => {
      target.querySelector('summary')?.focus();
      target.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(id);
  }, [reproduce]);
  const reason = !report.trim()
    ? 'Describe the bug first.'
    : !files.some((f) => f.editable)
      ? 'Allow edits in at least one excerpt.'
      : !configured(connection)
        ? 'Set up a model connection first.'
        : !probe.trim()
          ? 'Add an assertion that fails on the original code.'
          : guard.trim() === probe.trim()
            ? 'Use a different assertion for the private check.'
            : '';
  return (
    <details className="lab-repair" ref={panel}>
      <summary>Resolve with Auri</summary>
      <p>
        Reproduce the bug locally. If an assertion fails, let Auri propose and test a fix. You review the diff
        and decide whether to apply it.
      </p>
      <details>
        <summary>Generate regression tests</summary>
        {lead && (
          <article className="wrap">
            <strong>
              Investigate {lead.path} · L{lead.line}
            </strong>
            <p>
              {lead.claim} {lead.challenge}
            </p>
            <p>
              Use one failing case and a separate example that should keep working. This lead stays local.
            </p>
          </article>
        )}
        <TestBuilder
          files={files}
          draft={builder}
          change={(builder) => update({ builder })}
          useProbe={(probe) => update({ probe })}
          overwrite={!!probe}
          focus={lead?.path}
          useGuard={(guard) => update({ guard })}
          hasGuard={!!guard.trim()}
        />
      </details>
      <label>
        Regression probe
        <textarea
          className="lab-code"
          spellCheck={false}
          rows={5}
          maxLength={probeLimit}
          value={probe}
          onChange={(e) => update({ probe: e.target.value })}
          placeholder={"import { total } from 'r0/cart';\nassert(total(4) === 16);"}
        />
      </label>
      <p>
        Use a synchronous JS or TS assertion. Include every required module in the selection. The same probe
        runs unchanged on every attempt.
      </p>
      <button className="small" disabled={!files.length || !probe.trim()} onClick={test}>
        <Play size={14} /> Test original locally
      </button>
      <p>
        Runs in isolation against the selected files on disk. No edits, model requests or local revisions.
      </p>
      {original && (
        <div className="lab-outcome" role="status">
          <strong>Original</strong>
          <span className={original.status}>{original.status}</span>
          <p className="wrap">{original.message}</p>
          {!!original.diagnostics.length && <pre>{original.diagnostics.join('\n')}</pre>}
        </div>
      )}
      <details open={!!guard.trim() || undefined}>
        <summary>Private check · optional</summary>
        <label>
          Known-good behavior
          <textarea
            className="lab-code"
            spellCheck={false}
            autoComplete="off"
            rows={4}
            maxLength={probeLimit}
            value={guard}
            onChange={(event) => update({ guard: event.target.value })}
            placeholder={"import { total } from 'r0/cart';\nassert(total(0) === 0);"}
          />
        </label>
        <p>
          Add a case that already works. It must pass on both versions in isolation. Import every changed
          module. Auri keeps this check on the device and stops without retrying if the proposal breaks it.
        </p>
      </details>
      <label>
        Maximum model requests
        <select value={attempts} onChange={(e) => update({ attempts: Number(e.target.value) })}>
          {Array.from({ length: attemptLimit }, (_, i) => (
            <option key={i} value={i + 1}>
              {i + 1}
            </option>
          ))}
        </select>
      </label>
      <details>
        <summary>Preview first repair request</summary>
        <pre>{JSON.stringify(completionBody(connection, repairMessages(report, files, probe)), null, 2)}</pre>
      </details>
      <p className="wrap">
        Run up to {attempts} {attempts === 1 ? 'request' : 'requests'} in 90 seconds. Each sends the report,
        selected excerpts and probe to <b>{connection.endpoint || 'the configured endpoint'}</b>.{' '}
        {attempts > 1 && 'Retries include the previous edits and a failure or error status. '}Remove secrets
        before sending.
      </p>
      {reason && <p>{reason}</p>}
      <button className="primary" disabled={!!reason} onClick={() => submit(attempts)}>
        <Play size={14} /> Run repair loop
      </button>
    </details>
  );
}

export function RepairHistory({ log }: { log: RepairLog }) {
  return (
    <div className="lab-history">
      <h3>Repair history</h3>
      <p className="wrap">Original · {log.baseline.message}</p>
      {!!log.baseline.diagnostics.length && <pre>{log.baseline.diagnostics.join('\n')}</pre>}
      {log.attempts.map(({ files, outcome }, i) => (
        <div className="lab-outcome" key={i}>
          <strong>Attempt {i + 1}</strong>
          <span className={outcome.status}>{outcome.status}</span>
          <p className="wrap">{outcome.message}</p>
          {!!files.length && <p className="wrap">{files.join(', ')}</p>}
          {!!outcome.diagnostics.length && <pre>{outcome.diagnostics.join('\n')}</pre>}
        </div>
      ))}
      {log.guard && (
        <p className="wrap">
          Private check · original {log.guard.original}
          {log.guard.proposal && ' · proposal ' + log.guard.proposal}
        </p>
      )}
      {log.verified && <p>The proposal passed your fixed probe. No files have been saved.</p>}
    </div>
  );
}

export function ProjectCheckPanel({
  results,
  run,
  disabled,
}: {
  results?: ProjectChecks;
  disabled: boolean;
  run: (image: string, suite: Suite) => void;
}) {
  const [image, setImage] = useState('');
  const [suite, setSuite] = useState<Suite>('node');
  return (
    <details className="lab-repair">
      <summary>Run project tests in Docker</summary>
      <p>
        Compare the original and proposed snapshots in two disposable Linux containers on macOS or Linux. Use
        a trusted, installed Node image with any dependencies preinstalled under{' '}
        <code>/opt/yggdrasil/node_modules</code>.
      </p>
      <p>
        Tests read indexed JS, TS and JSON files from this workspace. Hidden paths and common credential names
        are excluded. No host mounts or external network. Output stays local and can contain secrets.
      </p>
      <fieldset disabled={disabled}>
        <label>
          Local Docker image
          <input
            placeholder="node:24"
            value={image}
            maxLength={241}
            onChange={(e) => setImage(e.target.value)}
          />
        </label>
        <label>
          Project command
          <select value={suite} onChange={(e) => setSuite(e.target.value as Suite)}>
            {Object.entries(suites).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button className="small" disabled={!image.trim()} onClick={() => run(image.trim(), suite)}>
          Review project checks…
        </button>
      </fieldset>
      {results && (
        <div aria-live="polite">
          <h3>Last project check</h3>
          <p className="wrap">
            {suites[results.suite]} · {results.count} files · {results.image.slice(0, 19)}
          </p>
          {results.excluded > 0 && <p className="warning wrap">{projectExclusions(results.excluded)}</p>}
          {(['before', 'after'] as const).map((side) => {
            const item = results[side];
            return (
              <details key={side}>
                <summary>
                  {side === 'before' ? 'Original' : 'Proposal'} · {item.status} · exit {item.code}
                </summary>
                <pre>
                  {item.output || 'No output.'}
                  {item.truncated ? '\nOutput truncated.' : ''}
                </pre>
              </details>
            );
          })}
          <p>Check which tests ran. A zero exit code can include skipped tests.</p>
        </div>
      )}
    </details>
  );
}

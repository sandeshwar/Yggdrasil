import { useState, type ReactNode } from 'react';
import { Route, FileSearch } from 'lucide-react';
import { incidentLimit } from '../../shared/incident';
import type { Reference } from '../../shared/assistant';
import type { FailureReport, Incident } from './failure';
import type { Trail } from './agent';

export function FailureInput({
  incident,
  pin,
  desktop,
  busy,
  reset,
  run,
}: {
  incident: Incident;
  pin: Reference;
  desktop: boolean;
  busy: boolean;
  reset: (reason: 'log' | 'options') => void;
  run: (log: string, history: boolean, compiler: boolean) => void;
}) {
  const [input, write] = useState(incident.debuggerStack?.slice(0, incidentLimit) ?? '');
  const [history, compare] = useState(desktop);
  const [compiler, compile] = useState(false);
  const change = (text: string) => {
    reset('log');
    write(text);
  };
  return (
    <>
      <h3>{incident.runtime ? 'Investigate a span' : 'Trace a failure'}</h3>
      {incident.runtime ? (
        <>
          <strong className="wrap">
            {pin.path} · L{pin.line}
          </strong>
          <p role="status">
            Recorded span · {incident.runtime.status} · {incident.runtime.elapsed} elapsed ·{' '}
            {incident.runtime.self} estimated self time
            {incident.runtime.longest ? ' · longest in selection' : ''}
          </p>
          {incident.runtime.compared && (
            <p className="wrap">
              Baseline · {incident.runtime.compared.status} · {incident.runtime.compared.baseline} elapsed.
              Change in elapsed time {incident.runtime.compared.delta}, self time{' '}
              {incident.runtime.compared.selfDelta}.
            </p>
          )}
          {incident.runtime.sourceChecked && (
            <p>Source matched the recorded deployment revision at handoff.</p>
          )}
          {incident.runtime.uncertain && (
            <p className="warning">Missing links or inconsistent child timing may affect this estimate.</p>
          )}
          <p>
            {incident.runtime.sourceChecked
              ? 'Verify other frames independently.'
              : 'Check that the local revision matches the deployment.'}{' '}
            Timing and status stay local. Span names, identifiers and attributes are excluded.
          </p>
        </>
      ) : incident.debuggerStack ? (
        <p>
          Stack locations from the local debugger. Confirm this checkout matches the paused process before
          tracing.
        </p>
      ) : incident.ci ? (
        <p className="wrap">
          Starting from a CI annotation at{' '}
          <b>
            {pin.path} · L{pin.line}
          </b>
          . Check the local revision. Remote messages and patches stay in Review.
        </p>
      ) : (
        <p>
          Match stack frames and build errors to files in this checkout. Auri follows dependencies and
          suggests tests. The log stays local.
        </p>
      )}
      <fieldset disabled={busy} className="failure-input">
        <label>
          Stack trace or build output{incident.ci || incident.runtime ? ' · optional' : ''}
          <textarea
            placeholder={
              'TypeError: Cannot read properties of undefined\n    at charge (src/billing.ts:42:12)'
            }
            spellCheck={false}
            autoComplete="off"
            maxLength={incidentLimit}
            rows={5}
            value={input}
            onChange={(event) => change(event.target.value)}
          />
        </label>
        <div className="spread">
          <small>
            {input.length.toLocaleString()} / {incidentLimit.toLocaleString()}
          </small>
          {input ? (
            <button className="auri-link" onClick={() => change('')}>
              Clear log
            </button>
          ) : (
            incident.stackText &&
            incident.stackText.length <= incidentLimit && (
              <button className="auri-link" onClick={() => change(incident.stackText)}>
                Use trace from Search
              </button>
            )
          )}
        </div>
        {desktop && (
          <div className="auri-options">
            <label>
              <input
                type="checkbox"
                checked={history}
                onChange={(event) => {
                  reset('options');
                  compare(event.target.checked);
                }}
              />
              Compare recent Git changes
            </label>
            <label>
              <input
                type="checkbox"
                checked={compiler}
                onChange={(event) => {
                  reset('options');
                  compile(event.target.checked);
                }}
              />
              Check JS and TS compiler links
            </label>
          </div>
        )}
        <button
          className="primary"
          disabled={!incident.ci && !incident.runtime && !input.trim()}
          onClick={() => run(input, history, compiler)}
        >
          <Route size={15} />
          Trace locally
        </button>
      </fieldset>
    </>
  );
}

export function FailureFindings({
  report,
  summary,
  source,
  inspect,
}: {
  report: FailureReport['incident'];
  summary: string;
  source: (point: Reference) => ReactNode;
  inspect: (path: string) => void;
}) {
  const { label, locations, ci, recent, checks } = report;
  const count = locations.frames.length + Number(!!ci) + Number(!!report.runtime);
  const total = count + locations.missing.length;
  function step(item: Trail, i: number) {
    return (
      <article key={i}>
        {source(item)}
        <div className="wrap">{item.text}</div>
      </article>
    );
  }
  return (
    <>
      <h3>{label} · local lead</h3>
      <div className="wrap">{summary}</div>
      {report.resumed && (
        <p>
          Using previously saved locations against the current index. The original input and approvals are
          excluded.
        </p>
      )}
      {report.hypotheses.length > 0 && (
        <>
          <h3>Ranked hypotheses</h3>
          <p>
            Reported locations take priority. Nearby edits, source patterns and static calls help order the
            leads. A search hit can point to the right file and still miss the failing line. Confirm each with
            a test.
          </p>
          {report.hypotheses.map((lead, index) => (
            <article key={lead.path} className="failure-lead">
              <strong>
                {index + 1}. {lead.claim}
              </strong>
              <div className="spread">
                {source(lead)}
                <button
                  className="small"
                  aria-label={'Inspect excerpt for ' + lead.path}
                  onClick={() => inspect(lead.path)}
                >
                  <FileSearch size={14} /> Inspect excerpt
                </button>
              </div>
              <div className="wrap">{lead.support.join(' · ')}</div>
              {lead.related && (
                <div className="wrap">
                  {source(lead.related)}
                  {lead.related.text}
                </div>
              )}
              <p>{lead.challenge}</p>
            </article>
          ))}
        </>
      )}
      {report.route.length > 0 && (
        <details open>
          <summary>
            Candidate call path · {report.route.length} {report.route.length === 1 ? 'link' : 'links'}
          </summary>
          <p>
            One possible route through the lead. Check argument values at each boundary. Static links cannot
            establish runtime execution.
          </p>
          <ol className="failure-route">
            {report.route.map((entry, i) => (
              <li key={i}>
                <div className="wrap">{entry.text}</div>
                {source(entry)}
                <small>
                  {entry.call.compiler ? 'TypeScript' : 'Static call'}
                  {locations.frames.some((frame) => frame.path === entry.path && frame.line === entry.line)
                    ? ' · reported line'
                    : ''}
                </small>
              </li>
            ))}
          </ol>
        </details>
      )}
      {total > 0 && (
        <details open>
          <summary>
            Reported locations · {count} of {total} matched
          </summary>
          {report.runtime && (
            <div className="spread">
              <small>Recorded span</small>
              {source(report.runtime)}
            </div>
          )}
          {ci && (
            <div className="spread">
              <small>CI annotation</small>
              {source(ci)}
            </div>
          )}
          {locations.frames.map((item) => (
            <div key={item.row} className="spread">
              <small>
                {item.kind} · input line {item.row}
              </small>
              {source(item)}
            </div>
          ))}
          {locations.missing.map((item) => (
            <p key={item.row} className="warning">
              Input line {item.row} · {item.reason}
            </p>
          ))}
        </details>
      )}
      {!!report.values.length && (
        <details>
          <summary>Local value flow · {report.values.length} locations</summary>
          <p>
            Possible inputs and uses around the leading location. Multiple callers can appear here. Check the
            runtime values for the failing request.
          </p>
          {report.values.map(step)}
        </details>
      )}
      {recent.length > 0 && (
        <>
          <h3>Recent changes</h3>
          {recent.map(step)}
          <p>A nearby edit is a lead. Confirm it by reproducing the failure on both revisions.</p>
        </>
      )}
      {checks.length > 0 && (
        <>
          <h3>How to verify</h3>
          {checks.map(step)}
        </>
      )}
    </>
  );
}

import { useState, type ReactNode } from 'react';
import { Route } from 'lucide-react';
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
  reset: () => void;
  run: (log: string, history: boolean) => void;
}) {
  const [input, write] = useState('');
  const [history, compare] = useState(desktop);
  const change = (text: string) => {
    reset();
    write(text);
  };
  return (
    <>
      <h3>Trace a failure</h3>
      {incident.ci ? (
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
          Stack trace or build output{incident.ci ? ' · optional' : ''}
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
                  reset();
                  compare(event.target.checked);
                }}
              />
              Compare recent Git changes
            </label>
          </div>
        )}
        <button
          className="primary"
          disabled={!incident.ci && !input.trim()}
          onClick={() => run(input, history)}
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
}: {
  report: FailureReport['incident'];
  summary: string;
  source: (point: Reference) => ReactNode;
}) {
  const { label, locations, ci, recent, checks } = report;
  const count = locations.frames.length + Number(!!ci);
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
      {total > 0 && (
        <details open>
          <summary>
            Reported locations · {count} of {total} matched
          </summary>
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

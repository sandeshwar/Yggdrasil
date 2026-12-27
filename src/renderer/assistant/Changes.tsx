import { ArrowUpRight } from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import { number, type Go } from '../ui';
import { lead, type ChangeReview, type Lead } from './reviewChanges';
import './changes.css';

type Props = {
  changes: NonNullable<Workspace['changes']>;
  review?: ChangeReview;
  go: Go;
  locked: boolean;
  investigate: (item: Lead) => void;
  diagnose?: (item: Lead) => void;
};
export function Changes({ changes, review, go, locked, investigate, diagnose }: Props) {
  const partial = changes.total > changes.added.length + changes.modified.length + changes.removed.length;
  return (
    <details className="auri-changes">
      <summary>
        Since last index · {number(changes.total)} {changes.total === 1 ? 'change' : 'changes'}
        <em>{review ? (review.notice ? 'Review' : 'Checked') : 'Checking…'}</em>
      </summary>
      <p>
        Local checks on a sample of changes and importers. Findings may predate the change. No tests or model
        requests run automatically.
      </p>
      {!!changes.removed.length && (
        <details>
          <summary>Removed from index · {changes.removed.length}</summary>
          {changes.removed.slice(0, 12).map((path) => (
            <p className="wrap" key={path}>
              {path}
            </p>
          ))}
          {changes.removed.length > 12 && <p>Showing the first 12 paths.</p>}
        </details>
      )}
      {review?.checks.map((check) => {
        const { path, reason, report, label, line } = check;
        return (
          <details key={path}>
            <summary className="wrap">
              <span>{label}</span>
              <small>
                {reason} · {path}
              </small>
            </summary>
            {!report ? (
              <p>Refresh the index to retry.</p>
            ) : (
              <>
                <div className="auri-options">
                  <button className="auri-link" onClick={() => go(path, 'Source', line)}>
                    Source · L{line} <ArrowUpRight size={13} />
                  </button>
                  <button className="auri-link" onClick={() => go(path, 'Impact')}>
                    {report.truncated ? 'At least ' : ''}
                    {number(report.reachable)} {report.reachable === 1 ? 'dependent' : 'dependents'}{' '}
                    <ArrowUpRight size={13} />
                  </button>
                </div>
                {report.issues.map((item, i) => (
                  <button key={i} className="auri-link" onClick={() => go(path, 'Source', item.line)}>
                    L{item.line} · {item.title} · {item.detail}
                  </button>
                ))}
                {!!report.cycle.length && (
                  <p className="wrap">
                    {report.cycle.slice(0, 8).join(' → ')}
                    {report.cycle.length > 8 ? ' …' : ''}
                  </p>
                )}
                {report.duplicates.map((d) => (
                  <button
                    className="auri-link"
                    key={d.path}
                    onClick={() => go(d.path, 'Source', d.otherLine)}
                  >
                    L{d.line} matches {d.path} L{d.otherLine}
                  </button>
                ))}
                {!!report.tests.length && <p>Suggested tests</p>}
                {report.tests.map((test) => (
                  <button key={test} className="auri-link" onClick={() => go(test, 'Source')}>
                    {test}
                  </button>
                ))}
                {label === 'No linked test found' && (
                  <p>Confirm coverage separately. Naming rules can miss tests.</p>
                )}
                {(report.partial || report.truncated) && <p>Inspection reached a sampling limit.</p>}
                <div className="auri-options">
                  <button className="small" disabled={locked} onClick={() => investigate(lead(check))}>
                    Investigate change
                  </button>
                  {diagnose && (
                    <button className="small" disabled={locked} onClick={() => diagnose(lead(check))}>
                      Test or repair
                    </button>
                  )}
                </div>
              </>
            )}
          </details>
        );
      })}
      {review && (!!review.omitted || partial) && (
        <p>Only part of this update was inspected. Open individual files for more checks.</p>
      )}
    </details>
  );
}

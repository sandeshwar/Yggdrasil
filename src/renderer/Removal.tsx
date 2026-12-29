import { AskAuri } from './AskAuri';
import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { focused } from '../shared/knowledge/focus';
import { looksLikeTest } from '../shared/reports';
import { download, Pending, useQuery, type Go } from './ui';

// Only request the incoming graph while this scenario is in use. Re-selecting
// another symbol in the same file reuses that snapshot.
export function Removal({
  path,
  line,
  citation,
  go,
}: {
  path: string;
  line: number;
  citation?: number;
  go: Go;
}) {
  const [open, toggle] = useState(false);
  const [symbol, pick] = useState('');
  useEffect(() => pick(''), [path, line, citation]);
  const { data, error } = useQuery(
    open ? { type: 'knowledge', path, line, depth: 4, direction: 'in' } : null,
  );
  const options = data?.nodes.filter((n) => n.path === path && n.callable) ?? [];
  const target =
    options.find((n) => n.id === symbol) ?? options.find((n) => n.id === data?.root) ?? options[0];
  const graph =
    data && target
      ? focused(data, { type: 'knowledge', path, direction: 'in', symbol: target.id, depth: 4 })
      : undefined;
  const nodes = new Map(data?.nodes.map((n) => [n.id, n]));
  const calls = Array.from(new Set(graph?.steps.map((step) => step.edge)))
    .map((id) => graph!.edges[id])
    .filter((edge) => edge.from !== target?.id);
  const sites = calls.filter((edge) => edge.to === target?.id);
  const files = new Set(calls.map((edge) => edge.path));
  const tests = Array.from(files).filter(looksLikeTest);
  return (
    <details className="review removal" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>Simulate removing a symbol</summary>
      {open &&
        (!data ? (
          <Pending error={error} />
        ) : !target || !graph ? (
          <p>No supported callable definitions found. Inspect file-level dependents below.</p>
        ) : (
          <>
            <label>
              Remove
              <select aria-label="Symbol to remove" value={target.id} onChange={(e) => pick(e.target.value)}>
                {options.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label} · L{n.line}
                  </option>
                ))}
              </select>
            </label>
            <p>
              {sites.length ? (
                <>
                  Removing this definition would leave{' '}
                  <b>
                    {sites.length} matched call {sites.length === 1 ? 'site' : 'sites'}
                  </b>{' '}
                  to review. The incoming chain spans {files.size} {files.size === 1 ? 'file' : 'files'}{' '}
                  including {tests.length} likely {tests.length === 1 ? 'test' : 'tests'}.
                </>
              ) : (
                'No incoming call sites matched in this sample. Check exports, indirect uses and dynamic calls before removal.'
              )}
            </p>
            {sites.slice(0, 10).map((site, i) => (
              <button
                key={i}
                className="file-link"
                onClick={() => go(site.path, 'Source', site.line)}
                title={site.path}
              >
                <ArrowUpRight size={14} />
                <span className="clip">
                  {nodes.get(site.from)?.label} · {site.path}
                </span>
                <small>L{site.line}</small>
              </button>
            ))}
            <p className={graph.truncated ? 'warning' : 'muted'}>
              {graph.truncated ? 'Partial result. ' : ''}Static callers up to four levels deep. No files
              changed or tests run.
            </p>
            <div className="spread">
              <AskAuri
                variant="action"
                about={'removing ' + target.label + ' at line ' + target.line}
                ask={() => go(path, 'Assist', target.line)}
              />
              <button className="small" onClick={() => go(path, 'Source', target.line)}>
                View definition
              </button>
              <button
                className="small"
                onClick={() =>
                  download(
                    'removal.json',
                    JSON.stringify(
                      {
                        scenario: 'remove',
                        target,
                        depth: 4,
                        truncated: graph.truncated,
                        sites,
                        calls,
                        tests,
                      },
                      null,
                      2,
                    ),
                  )
                }
              >
                Export scenario
              </button>
            </div>
          </>
        ))}
    </details>
  );
}

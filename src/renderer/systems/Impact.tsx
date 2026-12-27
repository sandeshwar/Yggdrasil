import { useContext, useEffect, useState } from 'react';
import { GitFork, X } from 'lucide-react';
import type { FleetBridge, FleetLocation } from '../../shared/fleet';
import type { LinkedImpact } from '../../shared/reach';
import { IndexRevision, message, Pending } from '../ui';
import { Evidence, type SystemsProps } from './Evidence';

export function Reach({
  point,
  bridge,
  ...props
}: SystemsProps & { point: FleetLocation; bridge: FleetBridge }) {
  const [open, toggle] = useState(false);
  const revision = useContext(IndexRevision);
  const [state, set] = useState<{ revision: typeof revision; data?: LinkedImpact; error?: string }>();
  const [tests, onlyTests] = useState(false);
  const [picked, pick] = useState<FleetLocation>();
  const workspace = props.workspace.id;
  useEffect(() => {
    if (!open) return;
    let live = true;
    bridge.request({ kind: 'impact', workspace, alias: point.repo, path: point.path }).then(
      (data) => {
        if (live && data.kind === 'impact') set({ revision, data });
      },
      (err) => {
        if (live) set({ revision, error: message(err) });
      },
    );
    return () => {
      live = false;
    };
  }, [bridge, workspace, point.repo, point.path, revision, open]);
  const current = state?.revision === revision ? state : undefined;
  const data = current?.data;
  const count = data?.groups.reduce((n, g) => n + g.sites.length, 0) ?? 0;
  const testCount = data?.groups.reduce((n, g) => n + g.sites.filter((s) => s.test).length, 0) ?? 0;
  const selected = data?.groups.some(
    (g) =>
      g.repo === picked?.repo &&
      g.sites.some((s) => s.path === picked.path && s.line === picked.line && (!tests || s.test)),
  )
    ? picked
    : undefined;
  return (
    <>
      <div className="sys-bar reach-tools">
        <button
          className="small"
          aria-expanded={open}
          onClick={() => {
            toggle(!open);
            pick(undefined);
            set(undefined);
          }}
        >
          <GitFork size={14} /> Impact across repositories
        </button>
        {open && data && count > 0 && (
          <label>
            <input type="checkbox" checked={tests} onChange={(e) => onlyTests(e.target.checked)} /> Likely
            tests ({testCount})
          </label>
        )}
      </div>
      {open &&
        (!data ? (
          <Pending error={current?.error} />
        ) : (
          <section aria-label="Repository impact" className="reach">
            <p role="status">
              {count} {count === 1 ? 'file' : 'files'} in {data.groups.length}{' '}
              {data.groups.length === 1 ? 'checkout' : 'checkouts'} may depend on{' '}
              <strong className="wrap">
                {point.repo} / {point.path}
              </strong>
              .
            </p>
            {data.partial && <p className="warning">A traversal limit was reached. Results are partial.</p>}
            {data.notes.map((note) => (
              <p key={note} className="sys-legend wrap">
                {note}
              </p>
            ))}
            <div className="scroll">
              {data.groups.map(({ repo, sites }) => {
                const items = sites.filter((s) => !tests || s.test);
                return (
                  items.length > 0 && (
                    <div key={repo}>
                      <h4>
                        {repo} · {items.length}
                      </h4>
                      {items.map((site) => (
                        <button
                          key={site.path}
                          className="fleet-match"
                          onClick={() => pick({ repo, path: site.path, line: site.line })}
                          aria-pressed={selected?.path === site.path && selected.repo === repo}
                        >
                          <strong className="clip">
                            {site.path} · L{site.line}
                          </strong>
                          <small className="clip">
                            {site.depth === 1 && repo !== site.provider
                              ? 'Package from ' + site.provider
                              : 'Imports'}{' '}
                            · {site.via}
                            {site.test ? ' · Likely test' : ''}
                          </small>
                        </button>
                      ))}
                    </div>
                  )
                );
              })}
            </div>
            <p className="sys-legend">
              Follows indexed imports. Cross-checkout matches use exact root package names and may differ from
              installed versions.
            </p>
            {selected && (
              <button className="small" onClick={() => pick(undefined)}>
                <X size={14} /> Back to original file
              </button>
            )}
          </section>
        ))}
      <Evidence {...props} linked point={selected ?? point} />
    </>
  );
}

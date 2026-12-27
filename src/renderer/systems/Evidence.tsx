import { useContext, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileCode2, MessageSquareText } from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import type { FleetLocation } from '../../shared/fleet';
import { api, IndexRevision, message, Pending, type Go } from '../ui';

export type SystemsProps = {
  workspace: Workspace;
  go: Go;
  ask: (path: string, line: number, linked?: FleetLocation) => void;
};

type Props = SystemsProps & {
  point: FleetLocation;
  linked: boolean;
  compact?: boolean;
  blocked?: boolean;
  verify?: () => Promise<boolean>;
};
export function Evidence(props: Props) {
  return <Excerpt key={JSON.stringify(props.point)} {...props} />;
}
function Excerpt({ workspace, go, ask, point, linked, compact, verify, blocked }: Props) {
  const { repo, path, line } = point;
  const [start, seek] = useState(Math.max(1, line - (compact ? 3 : 8)));
  const revision = useContext(IndexRevision);
  const [text, show] = useState<{
    revision: typeof revision;
    start: number;
    lines?: string[];
    error?: string;
  }>();
  const count = compact ? 7 : 32;
  const local = repo === 'r0';
  const [checking, busy] = useState(false);
  async function follow(button: HTMLButtonElement, action: () => void) {
    if (!verify) return action();
    busy(true);
    try {
      if ((await verify()) && button.isConnected) action();
    } finally {
      busy(false);
    }
  }
  useEffect(() => {
    let live = true;
    const read = local
      ? api().query({ type: 'source', path, start, count: compact ? count : count + 1 })
      : api().lab?.source(workspace.id, repo, path, start, compact ? count : count + 1);
    if (!read) show({ revision, start, error: 'This repository is no longer available.' });
    else
      read.then(
        (lines) => {
          if (live) show({ revision, start, lines });
        },
        (error) => {
          if (live) show({ revision, start, error: message(error) });
        },
      );
    return () => {
      live = false;
    };
  }, [workspace, repo, path, start, count, local, compact, revision]);
  const current = text?.start === start && text.revision === revision ? text : undefined;
  const lines = current?.lines;
  const inRange = !!lines && line >= start && line < start + Math.min(lines.length, count);
  const initial = Math.max(1, line - (compact ? 3 : 8));
  return (
    <section className="sys-preview" aria-label="System evidence">
      <header>
        <b className="wrap">
          {linked && repo + ' / '}
          {path} · L{line}
        </b>
        {local ? (
          <div>
            <button
              className="small"
              disabled={!inRange || checking || blocked}
              onClick={(e) => follow(e.currentTarget, () => go(path, 'Source', line))}
            >
              <FileCode2 size={14} /> Open source
            </button>
            <button
              className="small"
              disabled={!inRange || checking || blocked}
              onClick={(e) => follow(e.currentTarget, () => ask(path, line))}
            >
              <MessageSquareText size={14} /> Ask Auri
            </button>
          </div>
        ) : (
          <div>
            <span>Linked source · read only</span>
            {workspace.entry && api().assistant && (
              <button
                className="small"
                disabled={!inRange || checking || blocked}
                onClick={(e) => follow(e.currentTarget, () => ask(workspace.entry!, 1, { repo, path, line }))}
              >
                <MessageSquareText size={14} /> Inspect with Auri
              </button>
            )}
          </div>
        )}
      </header>
      {lines ? (
        <>
          {!inRange && start === initial && (
            <p className="warning">This line is outside the indexed source. Check the revision.</p>
          )}
          <pre className="scroll" aria-label="System source preview">
            {lines.slice(0, count).map((s, i) => (
              <span key={i} data-focus={start + i === line}>
                {String(start + i).padStart(4)} {s.length > 1200 ? s.slice(0, 1200) + '…' : s}
                {'\n'}
              </span>
            ))}
          </pre>
        </>
      ) : (
        <Pending error={current?.error} />
      )}
      {!compact && (start > 1 || start !== initial || (lines && lines.length > count)) && (
        <div className="sys-bar">
          <button
            className="icon"
            aria-label="Earlier source lines"
            disabled={start === 1}
            onClick={() => seek(Math.max(1, start - count))}
          >
            <ChevronLeft size={15} />
          </button>
          <button className="small" disabled={start === initial} onClick={() => seek(initial)}>
            Return to L{line}
          </button>
          <button
            className="icon"
            aria-label="Later source lines"
            disabled={!lines || lines.length <= count}
            onClick={() => seek(start + count)}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
    </section>
  );
}

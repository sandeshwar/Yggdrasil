import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { AudioLines, Maximize2, Minimize2, X, Pin } from 'lucide-react';
import type { Workspace } from '../../shared/platform';
import type { Connection, Reference } from '../../shared/assistant';
import { Pending, useQuery, type Go } from '../ui';
import './dock.css';

const Assistant = lazy(() => import('./Assistant'));
export type AuriFocus = Reference & {
  comparison?: { base: string; head: string };
  task?: 'Improve' | 'Debug' | 'Review';
};

// The workspace selection and Auri's explicit target have independent lifetimes.
// Browsing a citation must never silently retarget a pending edit or change consent.
export function useAuri(selection: Reference, restore?: AuriFocus) {
  const [target, pin] = useState(restore);
  const [visible, show] = useState(!!restore);
  const [expanded, expand] = useState(false);
  function hide() {
    show(false);
    expand(false);
  }
  function open(focus: AuriFocus) {
    pin(focus);
    show(true);
  }
  function toggle() {
    if (visible) hide();
    else open(target ?? selection);
  }
  function browse() {
    expand(false);
    if (window.innerWidth < 760) show(false);
  }
  return { selection, target, visible, expanded, expand, toggle, hide, open, browse };
}

export function AuriDock({
  state,
  workspace,
  go,
  refresh,
  stackText,
}: {
  state: ReturnType<typeof useAuri>;
  workspace: Workspace;
  go: Go;
  refresh: () => void;
  stackText: string;
}) {
  const { target, visible, expanded, selection, open, hide, expand } = state;
  const detail = useQuery(target ? { type: 'detail', path: target.path } : null);
  const [connection, configure] = useState<Connection>({
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    model: '',
    key: '',
  });
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (visible) panel.current?.focus({ preventScroll: true });
    else if (panel.current?.contains(document.activeElement))
      document.querySelector<HTMLButtonElement>('.auri-toggle')?.focus();
  }, [visible, target]);
  if (!target) return null;
  const different = selection.path !== target.path || selection.line !== target.line;
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Auri"
      className={'auri-dock' + (expanded ? ' expanded' : '')}
      hidden={!visible}
    >
      <div className="auri-head">
        <AudioLines size={18} strokeWidth={2.3} />
        <h2>Auri</h2>
        <button
          className="icon"
          title={expanded ? 'Dock Auri' : 'Expand Auri'}
          onClick={() => expand(!expanded)}
        >
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        <button className="icon" title="Hide Auri" onClick={hide}>
          <X size={18} />
        </button>
      </div>
      <div className="auri-pin">
        <Pin size={13} />
        <button
          className="clip"
          title={'Open ' + target.path + ' at line ' + target.line}
          onClick={() => go(target.path, 'Source', target.line)}
        >
          <span className="clip">{target.path}</span> L{target.line}
        </button>
        {different && (
          <button
            title={'Switch context to ' + selection.path + ' at line ' + selection.line}
            onClick={() => open(selection)}
          >
            Use selection
          </button>
        )}
      </div>
      {!detail.data ? (
        <Pending error={detail.error} />
      ) : (
        <Suspense fallback={<Pending />}>
          <Assistant
            key={JSON.stringify(target)}
            workspace={workspace}
            detail={detail.data}
            line={target.line}
            comparison={target.comparison}
            selection={selection}
            task={target.task}
            stackText={stackText}
            go={go}
            expand={() => expand(true)}
            refresh={refresh}
            connection={connection}
            configure={configure}
          />
        </Suspense>
      )}
    </aside>
  );
}

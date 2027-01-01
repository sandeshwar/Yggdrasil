import type { IncidentInput } from './failure';
import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { AudioLines, Maximize2, Minimize2, X, Pin } from 'lucide-react';
import type { Detail, Workspace } from '../../shared/platform';
import type { SentinelResult } from '../../shared/sentinel';
import { initialConnection, endpointUrl } from '../../shared/model';
import type { Connection, Reference } from '../../shared/assistant';
import { reviewChanges, type ChangeReview } from './reviewChanges';
import { countSentinelFindings } from './Sentinel';
import { api, Pending, useQuery, type Go } from '../ui';
import './dock.css';

const Assistant = lazy(() => import('./Assistant'));
export type AuriFocus = Reference & {
  linked?: Reference & { repo: string };
  incident?: true | IncidentInput;
  comparison?: { base: string; head: string };
  task?: 'Improve' | 'Debug' | 'Review';
};

// The workspace selection and Auri's explicit target have independent lifetimes.
// Browsing a citation must never silently retarget a pending edit or change consent.
export function useAuri(selection: Reference | undefined, restore?: AuriFocus, workspace?: Workspace) {
  const [checked, setChecked] = useState<{ workspace: Workspace; review: ChangeReview }>();
  const [sentinelState, setSentinelState] = useState<{
    workspace: Workspace;
    result: SentinelResult;
  }>();
  const [mutedSentinel, setMutedSentinel] = useState<Set<string>>(() => new Set());
  const workspaceId = workspace?.id;
  useEffect(() => {
    setMutedSentinel(new Set());
  }, [workspaceId]);
  const [generation, reopen] = useState(0);
  useEffect(() => {
    const changes = workspace?.changes;
    if (!workspace || !changes?.total) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      reviewChanges(api(), changes, signal).then(
        (review) => {
          if (!signal.aborted) setChecked({ workspace, review });
        },
        () => {
          if (!signal.aborted)
            setChecked({ workspace, review: { checks: [], omitted: changes.total, notice: 0 } });
        },
      );
      if (api().monitor) {
        api()
          .query({ type: 'sentinel' })
          .then(
            (result) => {
              if (!signal.aborted) setSentinelState({ workspace, result });
            },
            () => {},
          );
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [workspace]);
  const review = checked?.workspace === workspace ? checked?.review : undefined;
  const sentinel = sentinelState && sentinelState.workspace === workspace ? sentinelState.result : undefined;
  const sentinelCount = countSentinelFindings(sentinel, mutedSentinel);
  const totalNotice = (review?.notice ?? 0) + sentinelCount;
  const notice = totalNotice > 0 ? totalNotice : review?.notice;
  function muteSentinel(key: string) {
    setMutedSentinel((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }
  function resetMutedSentinel() {
    setMutedSentinel(new Set());
  }
  const [target, pin] = useState(restore);
  const [visible, show] = useState(!!restore);
  const [expanded, expand] = useState(false);
  function hide() {
    show(false);
    expand(false);
  }
  function open(focus: AuriFocus) {
    if (focus.linked || focus.incident) {
      reopen((value) => value + 1);
      expand(true);
    }
    pin(focus);
    show(true);
  }
  function toggle() {
    if (visible) hide();
    else if (target) show(true);
    else if (selection) open(selection);
  }
  function browse() {
    expand(false);
    if (window.innerWidth < 760) show(false);
  }
  return {
    review,
    sentinel,
    mutedSentinel,
    muteSentinel,
    resetMutedSentinel,
    notice,
    generation,
    selection,
    target,
    visible,
    expanded,
    expand,
    toggle,
    hide,
    open,
    browse,
  };
}

function useModelConnection() {
  const bridge = api().assistant;
  const [connection, update] = useState<Connection | undefined>(() =>
    bridge?.loadConnection ? undefined : initialConnection,
  );
  const [warning, notify] = useState('');
  const serial = useRef(0);
  useEffect(() => {
    if (!bridge?.loadConnection) return;
    const request = ++serial.current;
    bridge.loadConnection().then(
      (result) => {
        if (request !== serial.current) return;
        update(result.connection);
        notify(result.warning);
      },
      () => {
        if (request !== serial.current) return;
        update(initialConnection);
        notify('Could not load the saved model connection.');
      },
    );
    return () => {
      serial.current++;
    };
  }, [bridge]);

  function configure(next: Connection) {
    update(next);
    if (!bridge?.saveConnection) return;
    const request = ++serial.current;
    // Never send unfinished URLs or embedded credentials to the profile store.
    try {
      endpointUrl(next);
    } catch {
      return;
    }
    bridge.saveConnection(next === initialConnection ? null : next).then(
      (result) => {
        if (request === serial.current) notify(result);
      },
      () => {
        if (request === serial.current) notify('Could not save the model connection.');
      },
    );
  }
  return { connection, configure, warning };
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
  // An incremental update invalidates all worker query keys. Keep the same
  // editor mounted while its pin reloads so a draft survives that transition.
  const [last, keep] = useState<{ id: string; detail: Detail }>();
  useEffect(() => {
    if (detail.data) keep({ id: workspace.id, detail: detail.data });
  }, [detail.data, workspace.id]);
  const pinned =
    detail.data ?? (last?.id === workspace.id && last.detail.path === target?.path ? last.detail : undefined);
  const { connection, configure, warning } = useModelConnection();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (visible) panel.current?.focus({ preventScroll: true });
    else if (panel.current?.contains(document.activeElement))
      document.querySelector<HTMLButtonElement>('.auri-toggle')?.focus();
  }, [visible, target]);
  if (!target) return null;
  const different = selection && (selection.path !== target.path || selection.line !== target.line);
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
      {detail.error && pinned && (
        <p role="alert" className="warning wrap">
          Pinned file unavailable. Select a current file to update the context.
        </p>
      )}
      {warning && (
        <p role="alert" className="auri-storage-warning warning wrap">
          {warning}
        </p>
      )}
      {!pinned || !connection ? (
        <Pending error={detail.error} />
      ) : (
        <Suspense fallback={<Pending />}>
          <Assistant
            key={JSON.stringify([target, state.generation])}
            linked={target.linked}
            incident={target.incident}
            review={state.review}
            sentinel={state.sentinel}
            mutedSentinel={state.mutedSentinel}
            onMuteSentinel={state.muteSentinel}
            onResetMutedSentinel={state.resetMutedSentinel}
            workspace={workspace}
            detail={pinned}
            detailIssue={detail.data ? undefined : detail.error || 'Refreshing pinned file…'}
            line={target.line}
            comparison={target.comparison}
            selection={selection ?? target}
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

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Eye, Paperclip, Plus, Reply, SquarePen, X } from 'lucide-react';
import type { Attachment } from '../../shared/assistant';
import type { Go } from '../ui';

type Option = {
  label: string;
  selected: boolean;
  select: (selected: boolean) => void;
  detail?: string;
};

type Props = {
  locked: boolean;
  options: Option[];
  attachments: Attachment[];
  update: (items: Attachment[]) => void;
  go: Go;
  lines: ReactNode;
  preview: () => ReactNode;
  reset: () => void;
};

type Panel = 'context' | 'preview' | 'reset';

export function ChatTools({ locked, options, attachments, update, go, lines, preview, reset }: Props) {
  const [panel, open] = useState<Panel>();
  const bar = useRef<HTMLDivElement>(null);
  const selected = options.filter((item) => item.selected);
  useEffect(() => {
    if (!panel) return;
    function dismiss(event: Event) {
      if (!bar.current?.contains(event.target as Node)) open(undefined);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [panel]);
  function toggle(name: Panel) {
    return {
      'aria-expanded': panel === name,
      onClick: () => open(panel === name ? undefined : name),
    };
  }
  function close() {
    bar.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
    open(undefined);
  }
  return (
    <>
      <div
        className="auri-toolbar"
        ref={bar}
        onKeyDown={(e) => {
          if (panel && e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
      >
        {options.length > 0 && (
          <>
            <button {...toggle('context')}>
              <Plus size={15} />
              Context
              {!!attachments.length && (
                <span className="auri-count" aria-hidden="true">
                  <Paperclip size={12} />
                  {attachments.length}
                </span>
              )}
            </button>
            <div hidden={panel !== 'context'} className="auri-popover scroll">
              <fieldset disabled={locked}>
                <legend>Include with this message</legend>
                <div className="auri-options">
                  {options.map(({ label, selected, select, detail }) => (
                    <label key={label} title={detail}>
                      <input type="checkbox" checked={selected} onChange={(e) => select(e.target.checked)} />
                      {label}
                    </label>
                  ))}
                </div>
                {lines}
                <p>Use Investigate a feature to attach read-only excerpts.</p>
                {!!attachments.length && (
                  <button className="small" onClick={() => update([])}>
                    Clear all excerpts
                  </button>
                )}
              </fieldset>
              <button className="auri-link" onClick={close}>
                Done
              </button>
            </div>
            <button {...toggle('preview')}>
              <Eye size={15} />
              Preview request
            </button>
            <div hidden={panel !== 'preview'} className="auri-popover auri-preview scroll">
              <div className="spread">
                <strong>Request preview</strong>
                <button className="icon" aria-label="Close preview" onClick={close}>
                  <X size={15} />
                </button>
              </div>
              {panel === 'preview' && preview()}
            </div>
          </>
        )}
        <button className="auri-new" disabled={locked} {...toggle('reset')}>
          <SquarePen size={14} />
          New chat
        </button>
        <div hidden={panel !== 'reset'} className="auri-popover scroll">
          <strong>Start a new chat?</strong>
          <p>
            This clears the conversation, draft and any pending edit. Context returns to its defaults. Your
            pinned file and settings stay in place.
          </p>
          <div className="spread">
            <button className="small" onClick={close}>
              Keep chat
            </button>
            <button
              className="primary"
              disabled={locked}
              onClick={() => {
                open(undefined);
                reset();
              }}
            >
              Start new chat
            </button>
          </div>
        </div>
      </div>
      {(selected.length > 0 || attachments.length > 0) && (
        <div className="auri-chips scroll" role="group" aria-label="Included with next message">
          {selected.map(({ label, detail, select }) => (
            <button
              key={label}
              className={label === 'Previous answer' ? 'auri-chip auri-following' : 'auri-chip'}
              title={detail || label}
              disabled={locked}
              aria-label={'Remove ' + label}
              onClick={() => select(false)}
            >
              {label === 'Previous answer' && <Reply size={13} />}
              <span className="clip">
                {label}
                {detail && ' · ' + detail}
              </span>
              <X size={12} />
            </button>
          ))}
          {attachments.map(({ path, start, text }, index) => {
            const range = 'L' + start + '–' + (start + text.split('\n').length - 1);
            const file = path.split('/').pop();
            return (
              <span className="auri-chip" key={path + ':' + start + ':' + index}>
                <button title={path + ' ' + range} onClick={() => go(path, 'Source', start)}>
                  <Paperclip size={12} />
                  <span className="clip">{file}</span> {range}
                </button>
                <button
                  aria-label={'Remove excerpt ' + (index + 1) + ' from ' + path}
                  disabled={locked}
                  onClick={() => update(attachments.filter((_, i) => i !== index))}
                >
                  <X size={13} />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </>
  );
}

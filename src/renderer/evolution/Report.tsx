import { useEffect, useRef, useState } from 'react';
import { FileUp, X } from 'lucide-react';
import { number } from '../ui';
import { coverageLimit, parseCoverage, type Coverage } from './coverage';

export function Report({
  tip,
  head,
  report,
  load,
  stop,
  active,
}: {
  tip: string[];
  head: string;
  report?: Coverage;
  load: (report?: Coverage) => void;
  stop: () => void;
  active: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [error, warn] = useState('');
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  async function read(file: File) {
    const seq = ++request.current;
    warn('');
    try {
      if (file.size > coverageLimit) throw new Error('Choose a coverage report up to 2 MiB.');
      const text = await file.text();
      if (seq !== request.current) return;
      const next = parseCoverage(text, tip);
      if (next.commit !== undefined && next.commit !== head)
        throw new Error('The coverage commit does not match this snapshot.');
      load(next);
    } catch (e) {
      if (seq === request.current) warn(e instanceof Error ? e.message : 'Cannot read this coverage report.');
    }
  }
  return (
    <div className="ev-report">
      <input
        hidden
        aria-label="Open Cobertura report"
        type="file"
        accept=".xml,application/xml,text/xml"
        ref={input}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void read(file);
        }}
      />
      <button
        className="small"
        onClick={() => {
          stop();
          input.current?.click();
        }}
      >
        <FileUp size={14} />
        {report ? 'Replace coverage' : 'Import coverage'}
      </button>
      {report ? (
        <>
          <small>
            {number(report.files.size)} matched {report.files.size === 1 ? 'file' : 'files'} ·{' '}
            {number(report.skipped)} skipped {report.skipped === 1 ? 'class' : 'classes'} · Applied to{' '}
            {head.slice(0, 8)} inventory only.{' '}
            {report.commit ? 'Report commit matches this snapshot.' : 'Report revision unverified.'}{' '}
            {!active && 'Return to the latest snapshot for overlays.'}
          </small>
          <button
            className="icon"
            aria-label="Clear coverage"
            onClick={() => {
              request.current++;
              warn('');
              load(undefined);
            }}
          >
            <X size={14} />
          </button>
        </>
      ) : (
        <small>Cobertura XML · Local only · Match paths at {head.slice(0, 8)}</small>
      )}
      {error && (
        <span role="alert" className="warning">
          {error}
        </span>
      )}
    </div>
  );
}

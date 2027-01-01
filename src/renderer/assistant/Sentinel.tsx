import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CopyCheck, GitCompareArrows, BookmarkCheck, ShieldAlert, Radar } from 'lucide-react';
import type { SentinelResult } from '../../shared/sentinel';
import { api, message, type Go } from '../ui';
import './sentinel.css';

export function sentinelKey(kind: 'r' | 't' | 'd' | 'c', id: string) {
  return kind + ':' + id;
}

export function countSentinelFindings(result: SentinelResult | undefined, muted: ReadonlySet<string>) {
  if (!result) return 0;
  let total = 0;
  for (const r of result.reinventions)
    if (!muted.has(sentinelKey('r', `${r.path}:${r.symbol}:${r.existingPath}:${r.existingSymbol}`))) total++;
  for (const t of result.twins) if (!muted.has(sentinelKey('t', `${t.path}:${t.twinPath}`))) total++;
  for (const d of result.decisions) if (!muted.has(sentinelKey('d', `${d.id}:${d.citedPath}`))) total++;
  for (const c of result.contracts)
    if (!muted.has(sentinelKey('c', `${c.path}:${c.kind}:${c.name}:${c.change}`))) total++;
  return total;
}

type Props = {
  pinnedPath: string;
  autoResult?: SentinelResult;
  hasChanges: boolean;
  muted: ReadonlySet<string>;
  onMute: (key: string) => void;
  onResetMuted?: () => void;
  go: Go;
  locked: boolean;
  draft: (prompt: string) => void;
};

export function Sentinel({
  pinnedPath,
  autoResult,
  hasChanges,
  muted,
  onMute,
  onResetMuted,
  go,
  locked,
  draft,
}: Props) {
  const [manual, setManual] = useState<{ path?: string; result: SentinelResult }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const scanSeq = useRef(0);

  // Reset per-file manual scan and cancel in-flight scan updates when switching pinned file.
  useEffect(() => {
    scanSeq.current++;
    setBusy(false);
    setManual((current) => (current?.path && current.path !== pinnedPath ? undefined : current));
    setError('');
  }, [pinnedPath]);

  const active = manual?.result ?? autoResult;
  const rawTotal = active
    ? active.reinventions.length + active.twins.length + active.decisions.length + active.contracts.length
    : 0;
  const reinventions = (active?.reinventions ?? []).filter(
    (r) => !muted.has(sentinelKey('r', `${r.path}:${r.symbol}:${r.existingPath}:${r.existingSymbol}`)),
  );
  const twins = (active?.twins ?? []).filter((t) => !muted.has(sentinelKey('t', `${t.path}:${t.twinPath}`)));
  const decisions = (active?.decisions ?? []).filter(
    (d) => !muted.has(sentinelKey('d', `${d.id}:${d.citedPath}`)),
  );
  const contracts = (active?.contracts ?? []).filter(
    (c) => !muted.has(sentinelKey('c', `${c.path}:${c.kind}:${c.name}:${c.change}`)),
  );
  const total = reinventions.length + twins.length + decisions.length + contracts.length;
  const dismissedCount = Math.max(0, rawTotal - total);

  // Auto-open when new alerts arrive, while still letting the user collapse freely via <summary>.
  const prevTotal = useRef(0);
  useEffect(() => {
    if (total > 0 && prevTotal.current === 0) setOpen(true);
    prevTotal.current = total;
  }, [total]);

  async function scan(paths?: string[]) {
    const seq = ++scanSeq.current;
    setBusy(true);
    setError('');
    setOpen(true);
    try {
      const result = await api().query({ type: 'sentinel', ...(paths ? { paths } : {}) });
      if (seq !== scanSeq.current) return;
      setManual({ path: paths?.[0], result });
    } catch (e) {
      if (seq !== scanSeq.current) return;
      setError(message(e));
    } finally {
      if (seq === scanSeq.current) setBusy(false);
    }
  }

  return (
    <details className="auri-sentinel" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Architectural Sentinel
        <em>
          {busy
            ? 'Scanning…'
            : active
              ? total
                ? `${total} ${total === 1 ? 'alert' : 'alerts'}`
                : 'Clear'
              : 'Ready'}
        </em>
      </summary>
      <div className="auri-sentinel-bar">
        <p>Local anti-reinvention, co-change twins, memory triggers and contract drift.</p>
        <div className="auri-options">
          <button type="button" className="small" disabled={busy} onClick={() => scan([pinnedPath])}>
            <Radar size={13} /> Scan this file
          </button>
          {hasChanges && (
            <button type="button" className="small" disabled={busy} onClick={() => scan(undefined)}>
              Scan changes
            </button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="warning wrap">
          {error}
        </p>
      )}
      {active && !total && !busy && (
        <p className="auri-sentinel-meta">
          Checked {active.targets.length} {active.targets.length === 1 ? 'file' : 'files'}. No overlapping
          utilities, forgotten twins or contract drift detected.
        </p>
      )}

      {!!reinventions.length && (
        <div className="auri-sentinel-group">
          <h4>
            <CopyCheck size={13} /> Anti-reinvention · {reinventions.length}
          </h4>
          {reinventions.map((r) => {
            const key = sentinelKey('r', `${r.path}:${r.symbol}:${r.existingPath}:${r.existingSymbol}`);
            return (
              <div className="auri-sentinel-card is-reinvention" key={key}>
                <div className="auri-sentinel-head">
                  <span className="auri-sentinel-title">
                    {r.symbol} ↔ {r.existingSymbol}
                  </span>
                  <span className="auri-sentinel-pill">
                    {r.similarity}% · {r.basis}
                  </span>
                </div>
                <p className="auri-sentinel-meta">
                  <code>
                    {r.path}:{r.line}
                  </code>{' '}
                  overlaps existing{' '}
                  <code>
                    {r.existingPath}:{r.existingLine}
                  </code>
                  . {r.reason}.{r.sharedTerms.length > 0 && ` Shared terms: ${r.sharedTerms.join(', ')}.`}
                </p>
                <div className="auri-sentinel-actions">
                  <button
                    type="button"
                    className="auri-link"
                    onClick={() => go(r.existingPath, 'Source', r.existingLine)}
                  >
                    Open existing <ArrowUpRight size={13} />
                  </button>
                  <button type="button" className="auri-link" onClick={() => go(r.path, 'Source', r.line)}>
                    Open source <ArrowUpRight size={13} />
                  </button>
                  <button
                    type="button"
                    className="small"
                    disabled={locked}
                    onClick={() =>
                      draft(
                        `Check whether ${r.symbol} in ${r.path} (line ${r.line}) duplicates ${r.existingSymbol} in ${r.existingPath} (line ${r.existingLine}). Compare their edge cases and propose how to reuse or consolidate them safely.`,
                      )
                    }
                  >
                    Ask Auri to reuse
                  </button>
                  <button type="button" className="auri-sentinel-dismiss" onClick={() => onMute(key)}>
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!!twins.length && (
        <div className="auri-sentinel-group">
          <h4>
            <GitCompareArrows size={13} /> Forgotten co-change twins · {twins.length}
          </h4>
          {twins.map((t) => {
            const key = sentinelKey('t', `${t.path}:${t.twinPath}`);
            return (
              <div className="auri-sentinel-card is-twin" key={key}>
                <div className="auri-sentinel-head">
                  <span className="auri-sentinel-title">{t.twinPath}</span>
                  <span className="auri-sentinel-pill">
                    {t.confidence}% · {t.coChanges}/{t.totalChanges}
                  </span>
                </div>
                <p className="auri-sentinel-meta">
                  Changed alongside <code>{t.path}</code> in {t.coChanges} of {t.totalChanges} recent commits,
                  but untouched here.
                </p>
                <div className="auri-sentinel-actions">
                  <button type="button" className="auri-link" onClick={() => go(t.twinPath, 'Source', 1)}>
                    Open twin <ArrowUpRight size={13} />
                  </button>
                  <button type="button" className="auri-link" onClick={() => go(t.twinPath, 'Impact')}>
                    Impact <ArrowUpRight size={13} />
                  </button>
                  <button type="button" className="auri-sentinel-dismiss" onClick={() => onMute(key)}>
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!!decisions.length && (
        <div className="auri-sentinel-group">
          <h4>
            <BookmarkCheck size={13} /> Triggered repository decisions · {decisions.length}
          </h4>
          {decisions.map((d) => {
            const key = sentinelKey('d', `${d.id}:${d.citedPath}`);
            return (
              <div className="auri-sentinel-card is-decision" key={key}>
                <div className="auri-sentinel-head">
                  <span className="auri-sentinel-title">{d.title}</span>
                  <span className="auri-sentinel-pill">{d.relation}</span>
                </div>
                <p className="auri-sentinel-meta">
                  {d.excerpt} (
                  <code>
                    {d.citedPath}:{d.citedLine}
                  </code>
                  )
                </p>
                <div className="auri-sentinel-actions">
                  <button
                    type="button"
                    className="auri-link"
                    onClick={() => go(d.citedPath, 'Source', d.citedLine)}
                  >
                    Open cited <ArrowUpRight size={13} />
                  </button>
                  <button type="button" className="auri-sentinel-dismiss" onClick={() => onMute(key)}>
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!!contracts.length && (
        <div className="auri-sentinel-group">
          <h4>
            <ShieldAlert size={13} /> Live contract drift · {contracts.length}
          </h4>
          {contracts.map((c) => {
            const key = sentinelKey('c', `${c.path}:${c.kind}:${c.name}:${c.change}`);
            return (
              <div className="auri-sentinel-card is-contract" key={key}>
                <div className="auri-sentinel-head">
                  <span className="auri-sentinel-title">
                    {c.kind} {c.name}
                  </span>
                  <span className="auri-sentinel-pill">{c.change}</span>
                </div>
                <p className="auri-sentinel-meta">
                  <code>
                    {c.path}:{c.line}
                  </code>
                  {c.detail ? ` · ${c.detail}` : ''}
                </p>
                <div className="auri-sentinel-actions">
                  <button type="button" className="auri-link" onClick={() => go(c.path, 'Source', c.line)}>
                    Open source <ArrowUpRight size={13} />
                  </button>
                  <button type="button" className="auri-sentinel-dismiss" onClick={() => onMute(key)}>
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {dismissedCount > 0 && onResetMuted && (
        <div className="auri-sentinel-muted-bar">
          <span>
            {dismissedCount} dismissed {dismissedCount === 1 ? 'alert' : 'alerts'} hidden.
          </span>
          <button type="button" className="auri-sentinel-dismiss" onClick={onResetMuted}>
            Show all
          </button>
        </div>
      )}
    </details>
  );
}

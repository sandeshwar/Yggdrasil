import { useState } from 'react';
import {
  adapterFile,
  localInspector,
  validPort,
  type Adapter,
  type DebugAction,
  type SourcePoint,
} from '../../shared/debugger';

type Props = { initial: SourcePoint; busy: boolean; run: (action: DebugAction) => void };
export const runtimeNames: Record<Adapter, string> = {
  python: 'Python',
  go: 'Go',
  java: 'Java',
  rust: 'Rust',
};
const adapters = Object.keys(runtimeNames) as Adapter[];
const labels: Record<Adapter, string> = {
  python: 'debugpy',
  go: 'Delve',
  java: 'Java Debug Server',
  rust: 'lldb-dap',
};
const hints: Record<Adapter, string> = {
  python:
    'Use the port from debugpy.listen or the debugpy command below. Replace app.py with your entry file.',
  go: 'Use the port of an existing headless Delve session with your Go process already attached.',
  java: 'Enter the Java debug adapter port and the separate JDWP port of a running JVM.',
  rust: 'Enter the lldb-dap listener port and the separate GDB remote port of the local debug server.',
};
const examples: Partial<Record<Adapter, string>> = {
  python: 'python -m debugpy --listen 127.0.0.1:5678 --wait-for-client app.py',
  go: 'dlv exec ./app --headless --listen=127.0.0.1:2345 --api-version=2',
};

export function Attach({ initial, busy, run }: Props) {
  const [runtime, choose] = useState<Adapter | 'node'>(
    () => adapters.find((a) => adapterFile(a, initial.path)) ?? 'node',
  );
  const [url, edit] = useState('');
  return (
    <>
      <div className="flow-controls">
        <label>
          Runtime
          <select
            disabled={busy}
            value={runtime}
            onChange={(e) => {
              edit('');
              choose(e.target.value as Adapter | 'node');
            }}
          >
            <option value="node">Node.js · Inspector</option>
            {adapters.map((a) => (
              <option key={a} value={a}>
                {runtimeNames[a]} · {labels[a]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {runtime === 'node' ? (
        <>
          <h3>Attach to Node.js</h3>
          <p className="flow-note">
            Start a trusted local process with the inspector enabled. For example, replace <code>app.js</code>{' '}
            with your entry file.
          </p>
          <pre className="debug-command">node --inspect-brk=127.0.0.1:0 app.js</pre>
          <p className="flow-note">
            Paste the WebSocket URL printed after “Debugger listening on”. Keep it private. The inspector can
            control execution and reveal local values.
          </p>
          <form
            className="flow-controls"
            onSubmit={(event) => {
              event.preventDefault();
              if (localInspector(url)) run({ kind: 'attach', url });
            }}
          >
            <label className="flow-entry">
              Node inspector URL
              <input
                value={url}
                onChange={(event) => edit(event.target.value.trim())}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={busy}
                placeholder="ws://127.0.0.1:9229/…"
                type="password"
                maxLength={256}
              />
            </label>
            <button disabled={busy || !localInspector(url)} className="primary">
              Attach debugger
            </button>
          </form>
          {url && !localInspector(url) && (
            <p role="alert" className="flow-note warning">
              Use the full ws://127.0.0.1 URL including a port above 1023 and the inspector UUID.
            </p>
          )}
          <p className="flow-note">
            For an existing process, use its loopback inspector URL. Yggdrasil never launches it. Breakpoints
            share the selected file’s absolute path with that process. Leaving this view disconnects and can
            resume execution.
          </p>
        </>
      ) : (
        <AdapterForm key={runtime} adapter={runtime} initial={initial} busy={busy} run={run} />
      )}
    </>
  );
}

function AdapterForm({ adapter, initial, busy, run }: Props & { adapter: Adapter }) {
  const [port, input] = useState('');
  const [target, change] = useState('');
  const [stop, toggle] = useState(false);
  const separate = adapter === 'java' || adapter === 'rust';
  const valid = validPort(+port) && (!separate || (validPort(+target) && +target !== +port));
  return (
    <>
      <h3>Attach to {runtimeNames[adapter]}</h3>
      <p className="flow-note">
        Use trusted local processes listening on <code>127.0.0.1</code>. {hints[adapter]}
      </p>
      {examples[adapter] && <pre className="debug-command">{examples[adapter]}</pre>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && valid)
            run({
              kind: 'adapter',
              adapter,
              port: +port,
              ...(separate ? { targetPort: +target } : {}),
              ...(stop ? { breakpoint: initial } : {}),
            });
        }}
      >
        <div className="flow-controls">
          <label>
            Adapter port
            <input
              type="number"
              min={1024}
              max={65535}
              value={port}
              required
              disabled={busy}
              onChange={(event) => input(event.target.value)}
            />
          </label>
          {separate && (
            <label>
              {adapter === 'java' ? 'JDWP port' : 'GDB remote port'}
              <input
                type="number"
                min={1024}
                max={65535}
                value={target}
                required
                disabled={busy}
                onChange={(event) => change(event.target.value)}
              />
            </label>
          )}
          <button disabled={!valid || busy} className="primary">
            Attach debugger
          </button>
        </div>
        {port && separate && +target === +port && (
          <p role="alert" className="flow-note warning">
            Use different ports for the adapter and target.
          </p>
        )}
        {adapterFile(adapter, initial.path) && (
          <label className="debug-row debug-initial">
            <input
              type="checkbox"
              checked={stop}
              disabled={busy}
              onChange={(e) => toggle(e.target.checked)}
            />
            Set a breakpoint at {initial.path} · L{initial.line} before continuing
          </label>
        )}
      </form>
      <p className="flow-note">
        Attaching can release a waiting process. Breakpoints share file paths with the adapter and replace its
        previous breakpoints in that file. Leaving this view disconnects and may resume execution.
      </p>
    </>
  );
}

import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { Scope } from '../../shared/diagnosis';
import { download, message } from '../ui';
import { generate, targets, type TestCase, type TestTarget } from './generate';

type GuardOptions = {
  useGuard?: (probe: string) => void;
  hasGuard?: boolean;
};
function Examples({
  target,
  useProbe,
  overwrite,
  useGuard,
  hasGuard,
}: GuardOptions & {
  target: TestTarget;
  useProbe: (code: string) => void;
  overwrite: boolean;
}) {
  const [cases, setCases] = useState<TestCase[]>([{ args: target.examples[0], expected: '' }]);
  const [warning, warn] = useState('');
  const [control, setControl] = useState<TestCase>();
  const [output, show] = useState<ReturnType<typeof generate> & { guard?: string }>();
  function privateCase(row?: TestCase) {
    setControl(row);
    show(undefined);
    warn('');
  }
  function update(rows: TestCase[]) {
    setCases(rows);
    show(undefined);
    warn('');
  }
  function build() {
    try {
      const result = generate(target, cases);
      const guard = control ? generate(target, [control]).probe : undefined;
      if (guard && result.probe.split('\n').includes(guard.split('\n')[1])) {
        throw new Error('Use a separate example for the private check.');
      }
      show({ ...result, guard });
      warn('');
    } catch (error) {
      warn(message(error));
    }
  }
  return (
    <>
      <p className="wrap">
        {target.name}({target.parameters.join(', ')}) · Edit the example inputs. Enter each expected return
        value as a JSON number, string, boolean or null.
      </p>
      {cases.map((entry, i) => (
        <div key={i} className="test-case">
          <label>
            Arguments {i + 1} · JSON array
            <input
              value={entry.args}
              maxLength={1024}
              spellCheck={false}
              onChange={(e) =>
                update(cases.map((row) => (row === entry ? { ...row, args: e.target.value } : row)))
              }
            />
          </label>
          <label>
            Expected {i + 1}
            <input
              value={entry.expected}
              maxLength={1024}
              spellCheck={false}
              onChange={(e) =>
                update(cases.map((row) => (row === entry ? { ...row, expected: e.target.value } : row)))
              }
            />
          </label>
          <button
            className="icon"
            disabled={cases.length === 1}
            title={'Remove case ' + (i + 1)}
            onClick={() => update(cases.filter((r) => r !== entry))}
          >
            <X size={14} />
          </button>
        </div>
      ))}
      {useGuard && (
        <div className="auri-options">
          <label>
            <input
              type="checkbox"
              checked={!!control}
              onChange={(e) =>
                privateCase(e.target.checked ? { args: target.examples[1] ?? '[]', expected: '' } : undefined)
              }
            />
            Keep a passing case private
          </label>
        </div>
      )}
      {control && (
        <>
          <p>Choose behavior that already works. Only the local verifier receives this extra case.</p>
          <label>
            Private arguments · JSON array
            <input
              maxLength={1024}
              spellCheck={false}
              value={control.args}
              onChange={(e) => privateCase({ ...control, args: e.target.value })}
            />
          </label>
          <label>
            Private expected value
            <input
              maxLength={1024}
              spellCheck={false}
              value={control.expected}
              onChange={(e) => privateCase({ ...control, expected: e.target.value })}
            />
          </label>
        </>
      )}
      <div className="auri-options">
        <button
          className="small"
          disabled={cases.length >= 8}
          onClick={() => update([...cases, { args: target.examples[cases.length] ?? '[]', expected: '' }])}
        >
          Add case
        </button>
        <button className="small" onClick={build}>
          Generate test
        </button>
      </div>
      {warning && (
        <p className="warning" role="alert">
          {warning}
        </p>
      )}
      {output && (
        <>
          <pre>{output.probe}</pre>
          {output.guard && (
            <>
              <strong>Private check · local only</strong>
              <pre>{output.guard}</pre>
              {hasGuard && <p>This replaces the existing private check.</p>}
            </>
          )}
          <button
            className="small"
            onClick={() => {
              useProbe(output.probe);
              if (output.guard) useGuard?.(output.guard);
            }}
          >
            {output.guard
              ? 'Use regression probe and private check'
              : overwrite
                ? 'Replace regression probe'
                : 'Use regression probe'}
          </button>
          <details>
            <summary>Node test file</summary>
            <p className="wrap">
              Save at the root of {target.module.split('/')[0]}. Use a compatible Node loader for TypeScript
              or JSX. Running this test outside Auri executes checkout code with your permissions. Review it
              first.
            </p>
            <pre>{output.spec}</pre>
            <button className="small" onClick={() => download(target.name + '.test.mjs', output.spec)}>
              Download test
            </button>
          </details>
        </>
      )}
    </>
  );
}
export function TestBuilder({
  files,
  focus,
  useProbe,
  overwrite,
  useGuard,
  hasGuard,
}: GuardOptions & {
  files: Scope[];
  focus?: string;
  useProbe: (code: string) => void;
  overwrite: boolean;
}) {
  const [selected, select] = useState('');
  const code = JSON.stringify(files.map(({ path, text, repo }) => [repo, path, text]));
  const options = useMemo(() => targets(files), [code]);
  const key = (item: TestTarget) => item.module + '/' + item.name;
  const target =
    options.find((item) => key(item) === selected) ??
    options.find((item) => focus && item.module === 'r0/' + focus) ??
    options[0];
  return (
    <div className="test-builder">
      {target ? (
        <>
          <label>
            Export to test
            <select value={key(target)} onChange={(e) => select(e.target.value)}>
              {options.map((option) => (
                <option key={key(option)} value={key(option)}>
                  {option.module} · {option.name}
                </option>
              ))}
            </select>
          </label>
          <Examples
            key={key(target) + JSON.stringify(target.parameters)}
            target={target}
            useProbe={useProbe}
            useGuard={useGuard}
            hasGuard={hasGuard}
            overwrite={overwrite}
          />
        </>
      ) : (
        <p>
          Select an excerpt containing a named synchronous JS or TS function export with simple parameters, or
          write a regression probe below.
        </p>
      )}
    </div>
  );
}

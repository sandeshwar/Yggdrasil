import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { Scope } from '../../shared/diagnosis';
import { download, message } from '../ui';
import { generate, targets, type TestCase, type TestTarget } from './generate';

function Examples({
  target,
  useProbe,
  overwrite,
}: {
  target: TestTarget;
  useProbe: (code: string) => void;
  overwrite: boolean;
}) {
  const [cases, setCases] = useState<TestCase[]>([{ args: target.examples[0], expected: '' }]);
  const [warning, warn] = useState('');
  const [output, show] = useState<ReturnType<typeof generate>>();
  function update(rows: TestCase[]) {
    setCases(rows);
    show(undefined);
    warn('');
  }
  function build() {
    try {
      show(generate(target, cases));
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
          <button className="small" onClick={() => useProbe(output.probe)}>
            {overwrite ? 'Replace regression probe' : 'Use regression probe'}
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
  useProbe,
  overwrite,
}: {
  files: Scope[];
  useProbe: (code: string) => void;
  overwrite: boolean;
}) {
  const [selected, select] = useState('');
  const code = JSON.stringify(files.map(({ path, text, repo }) => [repo, path, text]));
  const options = useMemo(() => targets(files), [code]);
  const key = (item: TestTarget) => item.module + '/' + item.name;
  const target = options.find((item) => key(item) === selected) ?? options[0];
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

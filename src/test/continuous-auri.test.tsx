import { useState } from 'react';
import { Investigation } from '../renderer/assistant/Investigation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { Changes } from '../renderer/assistant/Changes';
import { IndexRevision } from '../renderer/ui';
import { AuriDock, useAuri } from '../renderer/assistant/Dock';
import { TestBuilder, type TestDraft } from '../renderer/assistant/TestBuilder';
import { generate, targets } from '../renderer/assistant/generate';
import { reviewChanges } from '../renderer/assistant/reviewChanges';
import { inspect, type Inspection } from '../shared/inspection';
import type { ChangeSet, Platform, Workspace } from '../shared/platform';

const ws: Workspace = {
  id: 'shop',
  name: 'Shop',
  location: 'repo',
  entry: 'price.ts',
  summary: { files: 2, symbols: 1, edges: 1, skipped: 0, updated: 1, languages: [] },
};
const clean: Inspection = {
  issues: [],
  duplicates: [],
  direct: 1,
  reachable: 1,
  filesChecked: 5,
  tests: [],
  cycle: [],
  partial: false,
  truncated: false,
};
const missing: Inspection = {
  ...clean,
  issues: [{ path: 'order.ts', line: 3, title: 'Unresolved import', detail: './cart' }],
  tests: ['order.spec.ts'],
};
const changes: ChangeSet = {
  modified: ['home.ts', 'checkout.spec.ts', 'cart.ts'],
  added: ['box.ts'],
  removed: ['cart.ts'],
  affected: ['order.ts', 'home.ts'],
  total: 5,
};
const apiFor = (query: unknown) => ({ query }) as Pick<Platform, 'query'>;
const file = {
  path: 'price.ts',
  text: 'export function price(q: number) {return 2*q}',
  repo: 'r0',
  start: 1,
  editable: false,
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('continuous Auri checks', () => {
  it.each([
    ['Python', '..pricing', 'os'],
    ['Rust', 'super::order', 'serde::de'],
    ['JavaScript', './cart?private=one', 'react'],
  ])('flags unresolved local imports for %s without URL parameters', (language, specifier, external) => {
    const report = inspect(
      {
        neighbors: () => [],
        readSource: () => '',
        detail: () => ({
          path: 'order',
          language,
          lines: 3,
          bytes: 250,
          symbols: [],
          dependents: [],
          imports: [
            { line: 2, specifier },
            { line: 3, specifier: external },
          ],
        }),
      },
      'order',
    );
    expect(report.issues).toEqual([
      { line: 2, path: 'order', title: 'Unresolved import', detail: specifier.split('?')[0] },
    ]);
  });
  it('inspects former callers, suppresses removed files, and distinguishes test names and traversal limits', async () => {
    const query = vi.fn(async ({ path }) =>
      path === 'order.ts' ? missing : path === 'box.ts' ? { ...clean, truncated: true } : clean,
    );
    const report = await reviewChanges(apiFor(query), changes, new AbortController().signal);
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls.map(([req]) => req.path)).not.toContain('cart.ts');
    expect(report.checks[0]).toMatchObject({ path: 'order.ts', label: 'Unresolved import', line: 3 });
    expect(report.checks[1]).toMatchObject({ path: 'home.ts', label: 'Check the replacement' });
    expect(report.notice).toBe(2);
    expect(report.checks.filter((item) => item.label === 'No linked test found')).toHaveLength(0);
  });
  it('bounds expensive inspections and isolates unavailable files', async () => {
    const query = vi.fn(async ({ path }) => {
      if (path === 'stale.ts') throw new Error('Stale source');
      if (path === 'many.ts') return { ...clean, direct: 12 };
      if (path === 'copy.ts')
        return { ...clean, duplicates: [{ line: 8, otherLine: 12, path: 'other.ts', length: 6 }] };
      if (path === 'cycle.ts') return { ...clean, cycle: ['cycle.ts', 'x.ts', 'cycle.ts'] };
      return clean;
    });
    const added = [
      'stale.ts',
      'many.ts',
      'copy.ts',
      'cycle.ts',
      ...Array.from({ length: 500 }, (_, i) => i + '.ts'),
    ];
    const report = await reviewChanges(
      apiFor(query),
      { added, modified: [], removed: [], total: added.length },
      new AbortController().signal,
    );
    expect(query).toHaveBeenCalledTimes(12);
    expect(report.omitted).toBe(492);
    expect(report.checks[0].label).toBe('Import cycle');
    expect(report.checks[1]).toMatchObject({ label: 'Repeated block', line: 8 });
    expect(report.checks[2].label).toBe('Check downstream impact');
    expect(report.checks[3].label).toBe('No linked test found');
    expect(report.checks[report.checks.length - 1]?.label).toBe('Inspection unavailable');
  });
  it('abandons an obsolete queue before it can read the next workspace', async () => {
    const abort = new AbortController();
    const query = vi.fn(async () => {
      abort.abort();
      return clean;
    });
    await expect(reviewChanges(apiFor(query), changes, abort.signal)).rejects.toThrow();
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('starts when Auri is closed, supersedes bursts and never queries a provider', async () => {
    vi.useFakeTimers();
    const query = vi.fn(async () => missing);
    const ask = vi.fn();
    vi.stubGlobal('yggdrasil', { query, assistant: { ask } });
    const { result, rerender } = renderHook(
      ({ workspace }) => useAuri({ path: 'order.ts', line: 1 }, undefined, workspace),
      { initialProps: { workspace: ws } },
    );
    await act(async () => vi.advanceTimersByTimeAsync(400).then(() => {}));
    expect(query).not.toHaveBeenCalled();
    rerender({ workspace: { ...ws, changes } });
    rerender({
      workspace: { ...ws, changes: { added: ['only.ts'], modified: [], removed: [], total: 1 } },
    });
    await act(async () => vi.advanceTimersByTimeAsync(400).then(() => {}));
    expect(result.current.visible).toBe(false);
    expect(result.current.notice).toBe(1);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith({ type: 'inspect', path: 'only.ts' });
    expect(ask).not.toHaveBeenCalled();
  });
  it(
    'keeps Auri drafts across index changes and clears consent to share a reloaded source range',
    { timeout: 20000 },
    async () => {
      const pin = { path: 'price.ts', line: 1 };
      const query = vi.fn(async ({ type }) => {
        if (type === 'detail')
          return {
            path: pin.path,
            language: 'TypeScript',
            symbols: [],
            imports: [],
            dependents: [],
            lines: 1,
          };
        if (type === 'inspect') return clean;
        if (type === 'knowledge') return { nodes: [], edges: [], steps: [] };
        if (type === 'source') return [file.text];
      });
      const ask = vi.fn();
      vi.stubGlobal('yggdrasil', {
        query,
        assistant: { ask, cancel: vi.fn(), lastEdit: async () => undefined },
      });
      function Editor({ workspace }: { workspace: Workspace }) {
        const state = useAuri(pin, pin, workspace);
        return (
          <IndexRevision.Provider value={workspace.summary.updated}>
            <AuriDock state={state} workspace={workspace} go={vi.fn()} refresh={vi.fn()} stackText="" />
          </IndexRevision.Provider>
        );
      }
      const { rerender } = render(<Editor workspace={ws} />);
      const prompt = await screen.findByLabelText('Ask Auri', {}, { timeout: 14000 });
      fireEvent.change(prompt, { target: { value: 'Draft question' } });
      const share = screen.getByLabelText('Source excerpt');
      fireEvent.click(share);
      expect(share).toBeChecked();
      rerender(<Editor workspace={{ ...ws, summary: { ...ws.summary, updated: 2 }, changes }} />);
      expect(screen.getByLabelText('Ask Auri')).toHaveValue('Draft question');
      expect(screen.getByLabelText('Source excerpt')).not.toBeChecked();
      expect(ask).not.toHaveBeenCalled();
    },
  );
  it('routes selected source, tests, investigation and repair through the exact citation', async () => {
    const go = vi.fn(),
      investigate = vi.fn(),
      diagnose = vi.fn();
    const update = { added: [], removed: ['cart.ts'], affected: ['order.ts'], modified: [], total: 1 };
    const review = await reviewChanges(
      apiFor(async () => missing),
      update,
      new AbortController().signal,
    );
    render(
      <Changes
        changes={update}
        review={review}
        go={go}
        investigate={investigate}
        diagnose={diagnose}
        locked={false}
      />,
    );
    fireEvent.click(screen.getByText(/Since last index/));
    fireEvent.click(screen.getByText('Unresolved import'));
    fireEvent.click(screen.getByText('Source · L3'));
    fireEvent.click(screen.getByText('order.spec.ts'));
    fireEvent.click(screen.getByText('Investigate change'));
    fireEvent.click(screen.getByText('Test or repair'));
    expect(go.mock.calls).toEqual([
      ['order.ts', 'Source', 3],
      ['order.spec.ts', 'Source'],
    ]);
    const lead = { path: 'order.ts', line: 3, question: expect.stringContaining('Unresolved import') };
    expect(investigate).toHaveBeenCalledWith(lead);
    expect(diagnose).toHaveBeenCalledWith(lead);
  });
});

describe('local regression generator', () => {
  function renderBuilder(
    useProbe: (probe: string) => void,
    useGuard?: (probe: string) => void,
    text = file.text,
  ) {
    function Builder() {
      const [draft, change] = useState<TestDraft>();
      return (
        <TestBuilder
          files={[{ ...file, text }]}
          overwrite={false}
          {...{ draft, change, useProbe, useGuard }}
        />
      );
    }
    render(<Builder />);
  }

  it('identifies top-level synchronous exports from the selected source and suggests boundary inputs', () => {
    const result = targets([
      {
        ...file,
        text: [
          'export function price(q: number, s: string, b: boolean) {return q}',
          'export const gift = (name: string) => name;',
          'export const n = n => 2*n, yes = function (v) {return v};',
          'export async function hidden() {}',
          'export const hidden2 = async x => x',
          'export function* gen(a){}',
          'export default function hidden3(){}',
          'const text = "export function fake(){}"',
          '// export function fake2(){}',
          'function privateFn(){}',
        ].join('\n'),
      },
      { ...file, path: 'other.d.ts' },
      { ...file, path: 'other.py' },
    ]);
    expect(result.map((item) => item.name)).toEqual(['price', 'gift', 'n', 'yes']);
    expect(result[0].examples).toEqual(['[0,"",false]', '[1,"sample",true]', '[-1,"",false]']);
    expect(result[1].parameters).toEqual(['name']);
  });
  it('quotes paths and values and rejects potentially misleading data and expression injection', () => {
    const target = targets([{ ...file, path: 'src/100% #"discount".ts' }])[0];
    const generated = generate(target, [
      { args: '[2]', expected: '4' },
      { args: '[0]', expected: '0' },
    ]);
    expect(generated.spec).toContain('./src/100%25%20%23%22discount%22.ts');
    expect(generated.probe).toContain(JSON.stringify('r0/src/100% #"discount".ts'));
    expect(generated.probe).toContain('assert(subject(0) === 0);');
    for (const args of ['1', '[1); alert(1)]', '[1e309]', '[{"__proto__":{}}]', '[]'.repeat(512)]) {
      expect(() => generate(target, [{ args, expected: '0' }])).toThrow();
    }
    for (const expected of ['1;alert(1)', '', '{}', '[2]', '9007199254740995']) {
      expect(() => generate(target, [{ args: '[12]', expected }])).toThrow();
    }
    for (const name of ['bad-name', 'price } from "other";', '__auriCount']) {
      expect(() => generate({ ...target, name }, [{ args: '[12]', expected: '24' }])).toThrow();
    }
  });
  it('keeps the control case out of the outgoing regression probe', () => {
    const useGuard = vi.fn(),
      useProbe = vi.fn();
    renderBuilder(useProbe, useGuard);
    fireEvent.change(screen.getByLabelText('Expected 1'), { target: { value: '9' } });
    fireEvent.click(screen.getByLabelText('Keep a passing case private'));
    fireEvent.change(screen.getByLabelText('Private arguments · JSON array'), {
      target: { value: '[6193]' },
    });
    fireEvent.change(screen.getByLabelText('Private expected value'), { target: { value: '12386' } });
    fireEvent.click(screen.getByText('Generate test'));
    expect(useGuard).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Use regression probe and private check'));
    expect(useProbe.mock.calls[0][0]).not.toMatch(/6193|12386/);
    expect(useGuard.mock.calls[0][0]).toContain('assert(subject(6193) === 12386);');
    fireEvent.change(screen.getByLabelText('Private expected value'), { target: { value: '1' } });
    expect(screen.queryByText('Use regression probe and private check')).toBeNull();
  });
  it('isolates public and private drafts by export and restores the generated test on return', () => {
    const useProbe = vi.fn(),
      useGuard = vi.fn();
    renderBuilder(useProbe, useGuard, file.text + '\nexport function tax(q: number) {return q/10}');
    const select = screen.getByLabelText('Export to test');
    fireEvent.change(screen.getByLabelText('Arguments 1 · JSON array'), { target: { value: '[41]' } });
    fireEvent.change(screen.getByLabelText('Expected 1'), { target: { value: '82' } });
    fireEvent.click(screen.getByLabelText('Keep a passing case private'));
    fireEvent.change(screen.getByLabelText('Private expected value'), { target: { value: '42' } });
    fireEvent.click(screen.getByText('Generate test'));
    const use = 'Use regression probe and private check';
    expect(screen.getByText(use)).toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'r0/price.ts/tax' } });
    expect(screen.getByLabelText('Expected 1')).toHaveValue('');
    expect(screen.queryByText(use)).toBeNull();
    expect(screen.queryByLabelText('Private expected value')).toBeNull();
    fireEvent.change(screen.getByLabelText('Expected 1'), { target: { value: '99' } });
    fireEvent.change(select, { target: { value: 'r0/price.ts/price' } });
    expect(screen.getByLabelText('Arguments 1 · JSON array')).toHaveValue('[41]');
    expect(screen.getByLabelText('Expected 1')).toHaveValue('82');
    expect(screen.getByLabelText('Private expected value')).toHaveValue('42');
    fireEvent.click(screen.getByText(use));
    expect(useGuard).toHaveBeenCalledOnce();
    expect(useProbe.mock.calls[0][0]).not.toContain('42');
  });

  it('requires expected values, invalidates edited examples and copies a test only on request', () => {
    const useProbe = vi.fn();
    renderBuilder(useProbe);
    fireEvent.click(screen.getByText('Generate test'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Expected 1'), { target: { value: '0' } });
    fireEvent.click(screen.getByText('Add case'));
    fireEvent.change(screen.getByLabelText('Expected 2'), { target: { value: '2' } });
    fireEvent.click(screen.getByText('Generate test'));
    expect(useProbe).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Use regression probe'));
    expect(useProbe.mock.calls[0][0]).toContain('assert(subject(1) === 2);');
    fireEvent.change(screen.getByLabelText('Expected 2'), { target: { value: '3' } });
    expect(screen.queryByText('Use regression probe')).toBeNull();
  });
});

it.each(['Memory title', 'Repository note'])(
  'pins handwritten memory at the first %s edit',
  async (first) => {
    const query = vi.fn(async () => []);
    vi.stubGlobal('yggdrasil', { query, assistant: { cancel: vi.fn() } });
    function view(updated: number, line: number) {
      return (
        <Investigation
          workspace={{ ...ws, summary: { ...ws.summary, updated } }}
          pin={{ path: 'price.ts', line }}
          go={vi.fn()}
          back={vi.fn()}
          settings={null}
          connection={{ endpoint: '', key: '', model: '' }}
        />
      );
    }
    const result = render(view(1, 1));
    const input = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    input(first, 'Price');
    await act(async () => result.rerender(view(1, 1)));
    expect(screen.getByLabelText(first)).toHaveValue('Price');
    expect(screen.queryByText(/older index/)).toBeNull();
    // A declaration above price moves the pinned source to the second line.
    await act(async () => result.rerender(view(2, 2)));
    input(first === 'Memory title' ? 'Repository note' : 'Memory title', 'Proposal');
    const save = screen.getByText('Save memory');
    expect(save).toBeDisabled();
    expect(screen.getByText(/older index/)).toBeInTheDocument();
    expect(query).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'save' }));
    fireEvent.click(screen.getByText(/Use pinned line instead/));
    expect(save).toBeEnabled();
    await act(async () => result.rerender(view(3, 2)));
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByText(/Use pinned line instead/));
    await act(async () => {
      fireEvent.click(save);
    });
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'save',
        generation: 3,
        draft: expect.objectContaining({ refs: [{ path: 'price.ts', line: 2 }] }),
      }),
    );
  },
);

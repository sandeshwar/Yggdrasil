import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { loadSourceMap } from '../renderer/debugger/sourceMap';
import { uniqueOriginal, type MapRequest, type MapResponse } from '../renderer/debugger/mapTypes';
import { SourceMapPanel } from '../renderer/debugger/SourceMapPanel';
import { RESULT_LIMIT, type Query } from '../shared/platform';

const script = 'lib/app.js';
const load = (override: Record<string, unknown> = {}) =>
  loadSourceMap(
    JSON.stringify({
      version: 3,
      file: 'app.js',
      mappings: ';;AACA;AADA',
      sources: ['../src/app.ts'],
      names: [],
      sourcesContent: ['no copies of embedded code'],
      ...override,
    }),
    'app.js.map',
    script,
  );

describe('source map projection', () => {
  it('resolves line and column offsets and skips unmapped runs', () => {
    const lookup = load({ mappings: 'AAAA,IAEE,C' });
    expect(lookup(1, 4)).toEqual({ path: 'src/app.ts', line: 1, column: 1 });
    expect(lookup(1, 5)).toEqual({ path: 'src/app.ts', line: 3, column: 3 });
    expect(lookup(1, 6)).toBeUndefined();
    expect(lookup(0, 1)).toBeUndefined();
    expect(lookup(2, 1)).toBeUndefined();
    const invoice = load();
    expect(invoice(3, 23)).toEqual({ path: 'src/app.ts', line: 2, column: 1 });
    expect(invoice(4, 1)).toEqual({ path: 'src/app.ts', line: 1, column: 1 });
  });
  it('uses relative, absolute or virtual suffixes without touching foreign URLs or file contents', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      expect(load({ sources: ['a%20b.ts'], sourceRoot: 'webpack://shop/./src' })(3, 1)?.path).toBe(
        'src/a b.ts',
      );
      expect(load({ sources: ['file:///D:/store/project/src/app.ts'] })(3, 1)?.path).toBe(
        'store/project/src/app.ts',
      );
      expect(load({ sources: ['https://example.invalid/src/app.ts'] })(3, 1)).toBeUndefined();
      expect(load({ sources: ['%00blocked'] })(3, 1)).toBeUndefined();
      expect(load({ sources: ['data:text/plain;base64,secret'] })(3, 1)).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it('rejects mismatched scripts, corrupt maps and unreasonable input before decoding', () => {
    expect(() => load({ file: 'app.jsx' })).toThrow(/different/);
    expect(() => load({ file: 'another/app.js' })).toThrow(/different/);
    expect(load({ file: undefined })(3, 1)).toBeDefined();
    for (const mappings of [
      '???',
      'AAA',
      'ACAA',
      'AADA',
      'A',
      'gggggggAA',
      'AAAg',
      'AA,',
      'AA,,,A',
      ';'.repeat(150001),
    ]) {
      if (mappings === 'A') expect(load({ mappings })(1, 1)).toBeUndefined();
      else expect(() => load({ mappings })).toThrow();
    }
    expect(() => load({ sources: new Array(4097).fill('x') })).toThrow();
    expect(() => load({ sections: [] })).toThrow();
    expect(() => load({ version: 2 })).toThrow();
    expect(() => loadSourceMap('secret data', 'x', 'x')).toThrow(/version 3/);
    expect(() => loadSourceMap(' '.repeat(4 * 1024 * 1024 + 1), 'x', 'x')).toThrow(/4 MiB/);
  });
  it('requires a unique whole path suffix on a complete index page', () => {
    const hit = (path: string) => ({ path, kind: 'file', label: path, line: 1 });
    expect(uniqueOriginal('src/a.ts', [hit('app/src/a.ts')])).toBe('app/src/a.ts');
    expect(uniqueOriginal('other/a.ts', [hit('app/src/a.ts')])).toBeUndefined();
    expect(uniqueOriginal('src/a.ts', [hit('app/src/a.ts'), hit('src/a.ts')])).toBeUndefined();
    expect(
      uniqueOriginal('src/a.ts', [hit('src/a.ts'), ...Array(RESULT_LIMIT - 1).fill(hit('b.ts'))]),
    ).toBeUndefined();
  });
});

afterEach(() => vi.unstubAllGlobals());
it('keeps map contents in a worker and navigates only to indexed lines in the selected frame', async () => {
  const frame = { path: script, line: 3, column: 8, name: 'run', depth: 0 };
  const go = vi.fn();
  const query = vi.fn(async (q: Query) =>
    q.type === 'search' ? [{ path: 'src/app.ts', line: 1 }] : ['indexed original'],
  );
  vi.stubGlobal('yggdrasil', { query });
  const jobs: WorkerMock[] = [];
  class WorkerMock {
    onmessage!: (e: { data: MapResponse }) => void;
    terminate = vi.fn();
    postMessage = vi.fn((req: MapRequest) => {
      if (req.kind === 'load') jobs.push(this);
    });
    post(data: MapResponse) {
      act(() => this.onmessage({ data }));
    }
  }
  vi.stubGlobal('Worker', WorkerMock);
  const view = render(<SourceMapPanel go={go} frame={frame} />);
  const loadMap = () =>
    fireEvent.change(screen.getByLabelText('Choose source map'), {
      target: { files: [new File(['mock map'], 'app.js.map')] },
    });
  expect(jobs).toHaveLength(0);
  loadMap();
  const job = jobs[0];
  job.post({ kind: 'ready' });
  expect(job.postMessage).toHaveBeenLastCalledWith({ kind: 'lookup', line: 3, column: 8, key: 1 });
  const point = { path: 'src/app.ts', line: 5, column: 1 };
  view.rerender(<SourceMapPanel go={go} frame={{ ...frame, line: 4 }} />);
  job.post({ kind: 'point', key: 1, point });
  expect(query).not.toHaveBeenCalled();
  job.post({ kind: 'point', key: 2, point });
  await screen.findByText('indexed original');
  expect(query).toHaveBeenLastCalledWith({ type: 'source', path: 'src/app.ts', start: 5, count: 1 });
  fireEvent.click(screen.getByText('Disconnect and open original'));
  expect(go).toHaveBeenCalledWith('src/app.ts', 'Source', 5);
  view.rerender(<SourceMapPanel go={go} frame={{ ...frame, path: 'another/app.js' }} />);
  expect(screen.queryByText('Disconnect and open original')).toBeNull();
  fireEvent.click(screen.getByText('Remove map'));
  expect(job.terminate).toHaveBeenCalledOnce();
  loadMap();
  view.unmount();
  await waitFor(() => expect(jobs[1].terminate).toHaveBeenCalledOnce());
}, 15000);

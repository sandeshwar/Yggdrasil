import { describe, it, expect } from 'vitest';
import { describeNodes, folderGraph, folderOf } from '../renderer/map/folders';
import type { Graph } from '../shared/platform';

describe('directory map', () => {
  it('retains the root, nested names, disconnected folders and filtered counts', () => {
    const paths = [
      'index.ts',
      'web/src/z.ts',
      'api/src/x.ts',
      'api/src/y.ts',
      'api/src/y.ts',
      'tools/script.py',
    ];
    const files: Graph = {
      nodes: paths.map((path) => ({ path, language: 'Text' })),
      edges: [
        [0, 1],
        [1, 2],
        [1, 3],
        [2, 1],
        [2, 3],
      ].map(([i, j]) => ({ from: paths[i], to: paths[j] })),
      truncated: true,
    };
    const { graph, members } = folderGraph(files);
    expect([...members.keys()]).toEqual(['.', 'web/src', 'api/src', 'tools']);
    expect(members.get('api/src')).toEqual(['api/src/x.ts', 'api/src/y.ts']);
    expect(graph.edges).toEqual([
      { from: '.', to: 'web/src', weight: 1 },
      { from: 'web/src', to: 'api/src', weight: 2 },
      { from: 'api/src', to: 'web/src', weight: 1 },
    ]);
    expect(graph.truncated).toBe(true);
    const labels = describeNodes(graph.nodes);
    expect(labels[0]).toEqual({ context: '', name: 'Project root', subtitle: '1 file' });
    expect(labels[2]).toEqual({ context: 'api', name: 'src', subtitle: '2 files' });
    expect(folderOf('src/file.cs')).toBe('src');
  });
  it('does not add hidden entries, even if their parent folder is present', () => {
    const { graph } = folderGraph({
      nodes: [
        { path: 'lib/a.go', language: 'Go' },
        { path: 'app.ts', language: 'TypeScript' },
      ],
      edges: [{ from: 'app.ts', to: 'lib/hidden.go' }],
      truncated: false,
    });
    expect(graph.edges).toHaveLength(0);
    expect(graph.nodes).toHaveLength(2);
  });
});

it('keeps distinguishing path components for repeated filenames and folders', () => {
  const paths = [
    'packages/dom/src/index.ts',
    'packages/core/src/index.ts',
    'packages/dom/src/transforms',
    'packages/dom/__tests__/transforms',
    'packages/core/src/transforms',
  ];
  const descriptions = describeNodes(
    paths.map((path) => ({ path, language: path.endsWith('.ts') ? 'TypeScript' : 'Folder' })),
  );
  expect(descriptions.map((d) => d.context)).toEqual(['dom', 'core', 'dom/src', 'dom/__tests__', 'core/src']);
});

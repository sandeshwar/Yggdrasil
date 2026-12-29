import { describe, it, expect } from 'vitest';
import type { GraphNodeType } from '@shared/types';
import {
  exportSubgraph,
  exportToMermaid,
  exportToPlantUML,
  DiagramExportOptions,
  MermaidDirection,
  PlantUMLArrowStyle,
} from '@main/analysis/diagramExport';

describe('Diagram Export', () => {
  const mockNodes: GraphNodeType[] = [
    {
      id: 'app',
      label: 'App.tsx',
      path: 'src/App.tsx',
      imports: ['header', 'sidebar', 'content'],
      importedBy: [],
      preview: '',
      lines: 50,
    },
    {
      id: 'header',
      label: 'Header.tsx',
      path: 'src/components/Header.tsx',
      imports: ['logo', 'nav'],
      importedBy: ['app'],
      preview: '',
      lines: 30,
    },
    {
      id: 'sidebar',
      label: 'Sidebar.tsx',
      path: 'src/components/Sidebar.tsx',
      imports: [],
      importedBy: ['app'],
      preview: '',
      lines: 40,
    },
    {
      id: 'content',
      label: 'Content.tsx',
      path: 'src/components/Content.tsx',
      imports: ['article'],
      importedBy: ['app'],
      preview: '',
      lines: 25,
    },
    {
      id: 'article',
      label: 'Article.tsx',
      path: 'src/components/Article.tsx',
      imports: [],
      importedBy: ['content'],
      preview: '',
      lines: 60,
    },
    {
      id: 'logo',
      label: 'Logo.tsx',
      path: 'src/components/Logo.tsx',
      imports: [],
      importedBy: ['header'],
      preview: '',
      lines: 15,
    },
    {
      id: 'nav',
      label: 'Nav.tsx',
      path: 'src/components/Nav.tsx',
      imports: [],
      importedBy: ['header'],
      preview: '',
      lines: 35,
    },
  ];

  describe('exportToMermaid', () => {
    it('should export basic graph to Mermaid format', () => {
      const result = exportToMermaid(mockNodes);

      expect(result).toContain('graph TD');
      expect(result).toContain('app[App.tsx]');
      expect(result).toContain('header[Header.tsx]');
    });

    it('should include edges between nodes', () => {
      const result = exportToMermaid(mockNodes);

      expect(result).toContain('app --> header');
      expect(result).toContain('app --> sidebar');
      expect(result).toContain('header --> logo');
    });

    it('should support different directions', () => {
      const options: DiagramExportOptions = { direction: 'LR' };
      const result = exportToMermaid(mockNodes, options);

      expect(result).toContain('graph LR');
    });

    it('should support node type styling', () => {
      const options: DiagramExportOptions = {
        includeNodeTypes: true,
        typeStyles: {
          component: { shape: 'rounded', color: '#4CAF50' },
        },
      };
      const result = exportToMermaid(mockNodes, options);

      expect(result).toContain('classDef');
    });

    it('should filter nodes by path pattern', () => {
      const options: DiagramExportOptions = {
        includeFilter: { pathPattern: 'components' },
      };
      const result = exportToMermaid(mockNodes, options);

      // Should include header, sidebar, etc. but not app
      expect(result).toContain('header');
      expect(result).not.toContain('app[App.tsx]');
    });
  });

  describe('exportToPlantUML', () => {
    it('should export basic graph to PlantUML format', () => {
      const result = exportToPlantUML(mockNodes);

      expect(result).toContain('@startuml');
      expect(result).toContain('@enduml');
      expect(result).toContain('app');
      expect(result).toContain('header');
    });

    it('should include relationships', () => {
      const result = exportToPlantUML(mockNodes);

      expect(result).toContain('app --> header');
      expect(result).toContain('app --> sidebar');
    });

    it('should support different arrow styles', () => {
      const options: DiagramExportOptions = {
        plantUMLArrowStyle: 'dashed',
      };
      const result = exportToPlantUML(mockNodes, options);

      expect(result).toContain('app .. header');
    });

    it('should support skinparam styling', () => {
      const options: DiagramExportOptions = {
        theme: 'light',
        useSkinparams: true,
      };
      const result = exportToPlantUML(mockNodes, options);

      expect(result).toContain('skinparam');
    });

    it('should add node metadata as notes', () => {
      const options: DiagramExportOptions = {
        includeMetadata: true,
      };
      const result = exportToPlantUML(mockNodes, options);

      expect(result).toContain('note right of');
      expect(result).toContain('end note');
    });
  });

  describe('DiagramExportOptions', () => {
    it('should limit depth when maxDepth is set', () => {
      const options: DiagramExportOptions = {
        maxDepth: 1,
      };
      const result = exportToMermaid(mockNodes, options);

      // app -> header should exist
      expect(result).toContain('app --> header');
      // header -> logo should NOT exist (depth 2)
      expect(result).not.toContain('header --> logo');
    });

    it('should only include specified nodes', () => {
      const options: DiagramExportOptions = {
        includeOnly: ['app', 'header', 'logo'],
      };
      const result = exportToMermaid(mockNodes, options);

      expect(result).toContain('app');
      expect(result).toContain('header');
      expect(result).toContain('logo');
      expect(result).not.toContain('sidebar');
    });
  });
});

describe('shared diagram projection', () => {
  const graph = [
    ['a', ['b', 'b'], []],
    ['b', ['c'], ['a']],
    ['c', [], ['b']],
    ['x', ['y'], ['y']],
    ['y', ['x'], ['x']],
  ].map(([id, imports, importedBy]) => ({
    id,
    label: id,
    path: id + '.ts',
    imports,
    importedBy,
    lines: 2,
    preview: '',
  })) as GraphNodeType[];
  it.each([exportToMermaid, exportToPlantUML])(
    'deduplicates edges and respects depth, filters and cycles in %s',
    (format) => {
      const filtered = format(graph, { includeOnly: ['a', 'b', 'c'], maxDepth: 1 });
      expect(filtered.match(/\w --> \w/g)).toEqual(['a --> b']);
      expect(filtered).not.toMatch(/c\[c|as c\b/);
      const all = format(graph);
      expect(all.match(/\w --> \w/g)).toEqual(['a --> b', 'b --> c', 'x --> y', 'y --> x']);
      expect(format(graph, { includeFilter: { pathPattern: '^[abc]' } })).not.toContain('x --> y');
    },
  );
});

it.each(['mermaid', 'plantuml'] as const)(
  'uses the requested root in a %s cycle and keeps distinct node ids',
  (format) => {
    const graph = ['a/b', 'a_b'].map((id, i, ids) => ({
      id,
      label: i ? 'second' : 'first',
      path: id,
      imports: [ids[1 - i]],
      importedBy: [ids[1 - i]],
      lines: 1,
      preview: '',
    }));
    const root = exportSubgraph(graph, 'a_b', format, { maxDepth: 0 });
    expect(root).toContain('second');
    expect(root).not.toContain('first');
    const both = exportSubgraph(graph, 'a_b', format);
    const edges = Array.from(both.matchAll(/(\w+) --> (\w+)/g), (match) => match.slice(1));
    expect(edges).toHaveLength(2);
    expect(edges[0][0]).not.toBe(edges[0][1]);
    expect(edges[1]).toEqual([...edges[0]].reverse());
  },
);

it('escapes diagram labels and assigns styles only to exported node aliases', () => {
  const node = {
    id: 'src/card.ts',
    label: 'Card["brief"]\nnext',
    path: 'src/card.ts',
    imports: [],
    importedBy: [],
    lines: 12,
    preview: '',
  };
  const mermaid = exportToMermaid([node], {
    includeNodeTypes: true,
    typeStyles: { 'src/card.ts': { color: '#fff' }, removed: { color: '#eee' } },
  });
  expect(mermaid).toContain('src_card_ts["Card[#quot;brief#quot;] next"]');
  expect(mermaid).toContain('class src_card_ts style_1');
  expect(mermaid).not.toContain('class removed');
  expect(exportToPlantUML([node])).toContain('class "Card[<U+0022>brief<U+0022>] next" as src_card_ts');
});

it.each([exportToMermaid, exportToPlantUML])('keeps downstream leaves out of cycle roots in %s', (render) => {
  const node = (id: string, ...imports: string[]) => ({
    id,
    label: id,
    path: id,
    imports,
    importedBy: [],
    preview: '',
    lines: 1,
  });
  const a = node('alpha', 'bravo'),
    b = node('bravo', 'alpha', 'tail'),
    tail = node('tail');
  for (const nodes of [
    [tail, a, b],
    [b, a, tail],
    [a, b, tail],
  ]) {
    const roots = render(nodes, { maxDepth: 0 });
    expect(roots).toContain('alpha');
    expect(roots).not.toMatch(/bravo|tail/);
    const first = render(nodes, { maxDepth: 1 });
    expect(first).toContain('alpha --> bravo');
    expect(first).not.toContain('tail');
    expect(render(nodes, { maxDepth: 2 })).toContain('bravo --> tail');
  }
});

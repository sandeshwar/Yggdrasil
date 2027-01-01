import { describe, expect, it } from 'vitest';
import { buildAtlas, type AtlasResult } from '../shared/atlas';
import { validate } from '../main/validation';
import { buildAtlasLayout, sampleTerrainHeight } from '../renderer/atlas/layout';
import { mat4BlendedProjection, mat4LookAt, mat4Multiply, projectPoint } from '../renderer/atlas/math';
import { capture } from '../renderer/investigations/steps';
import { browserProject, desktopProject } from './indexFixtures';

describe('atlas data contract', () => {
  it('validates atlas queries and rejects unsafe paths or extra fields', () => {
    expect(() => validate({ type: 'atlas' })).not.toThrow();
    expect(() => validate({ type: 'atlas', dir: '' })).not.toThrow();
    expect(() => validate({ type: 'atlas', dir: 'src/shared' })).not.toThrow();
    expect(() => validate({ type: 'atlas', dir: '../escape' })).toThrow();
    expect(() => validate({ type: 'atlas', dir: 'src', extra: true })).toThrow();
  });

  it('produces identical atlas results across desktop SQLite and browser memory indexes', async () => {
    const files = {
      'src/a.ts':
        "import { helper } from './b';\nimport type { Kind } from './b';\nexport function run(k: Kind) { return helper(k); }\n",
      'src/b.ts': 'export type Kind = string;\nexport function helper(v: Kind) { return v.trim(); }\n',
      'lib/extra.ts': "import { run } from '../src/a';\nexport const out = run('ok');\n",
    };
    const browser = await browserProject(files);
    const browserAll = browser.execute({ type: 'atlas', dir: '' }) as AtlasResult;
    const browserSrc = browser.execute({ type: 'atlas', dir: 'src' }) as AtlasResult;

    desktopProject(files, (db) => {
      expect(db.atlas('')).toEqual(browserAll);
      expect(db.atlas('src')).toEqual(browserSrc);
    });

    expect(browserAll.nodes.map((n) => n.path)).toEqual(['lib/extra.ts', 'src/a.ts', 'src/b.ts']);
    expect(browserSrc.nodes.map((n) => n.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(browserSrc.edges).toEqual([{ from: 0, to: 1, weight: 2, typeOnly: false }]);
  });

  it('deduplicates edges and marks typeOnly only when all links are type-only', () => {
    const result = buildAtlas(
      '',
      [
        { path: 'src/a.ts', language: 'TypeScript', lines: 50, bytes: 800 },
        { path: 'src/b.ts', language: 'TypeScript', lines: 120, bytes: 2000 },
        { path: 'src/c.ts', language: 'TypeScript', lines: 40, bytes: 600 },
      ],
      [
        { from: 'src/a.ts', to: 'src/b.ts', typeOnly: true },
        { from: 'src/a.ts', to: 'src/b.ts', typeOnly: false },
        { from: 'src/b.ts', to: 'src/c.ts', typeOnly: true },
        { from: 'src/a.ts', to: 'src/a.ts', typeOnly: false },
      ],
      (path) => ({
        count: path === 'src/b.ts' ? 20 : 2,
        items: Array.from({ length: path === 'src/b.ts' ? 20 : 2 }, (_, i) => ({
          name: `sym${i}`,
          kind: 'function',
          line: i + 1,
        })),
      }),
    );

    expect(result.truncated).toBe(false);
    expect(result.totalFiles).toBe(3);
    expect(result.edges).toHaveLength(2);
    const ab = result.edges.find((e) => e.from === 0 && e.to === 1)!;
    expect(ab.weight).toBe(2);
    expect(ab.typeOnly).toBe(false);
    const bc = result.edges.find((e) => e.from === 1 && e.to === 2)!;
    expect(bc.weight).toBe(1);
    expect(bc.typeOnly).toBe(true);
    expect(result.nodes[1].symbolCount).toBe(20);
    expect(result.nodes[1].symbols).toHaveLength(16);
    expect(result.nodes[1].inDeg).toBe(1);
    expect(result.nodes[1].outDeg).toBe(1);
  });

  it('caps nodes by degree and marks truncated', () => {
    const files = Array.from({ length: 6 }, (_, i) => ({
      path: `src/f${i}.ts`,
      language: 'TypeScript',
      lines: 20,
      bytes: 200,
    }));
    const edges = [
      { from: 'src/f5.ts', to: 'src/f4.ts', typeOnly: false },
      { from: 'src/f4.ts', to: 'src/f5.ts', typeOnly: false },
    ];
    const result = buildAtlas('', files, edges, () => ({ count: 0, items: [] }), 2, 10);
    expect(result.truncated).toBe(true);
    expect(result.nodes.map((n) => n.path)).toEqual(['src/f4.ts', 'src/f5.ts']);
  });
});

describe('atlas 2D/3D layout, math, and navigation persistence', () => {
  it('handles empty workspaces without NaN or crashes', () => {
    const empty = buildAtlas('', [], [], () => ({ count: 0, items: [] }));
    const scene = buildAtlasLayout(empty);
    expect(scene.placements).toEqual([]);
    expect(scene.arcs).toEqual([]);
    expect(scene.terrain.clusters).toEqual([]);
    expect(Number.isFinite(scene.extent)).toBe(true);
  });

  it('computes finite city districts, semantic terrain, cycles, and bundled arcs', () => {
    const atlas = buildAtlas(
      '',
      [
        { path: 'src/core/engine.ts', language: 'TypeScript', lines: 300, bytes: 8000 },
        { path: 'src/core/math.ts', language: 'TypeScript', lines: 100, bytes: 2500 },
        { path: 'src/ui/App.tsx', language: 'TSX', lines: 180, bytes: 4200 },
        { path: 'src/ui/App.test.tsx', language: 'TSX', lines: 90, bytes: 2100 },
      ],
      [
        { from: 'src/core/engine.ts', to: 'src/core/math.ts', typeOnly: false },
        { from: 'src/core/math.ts', to: 'src/core/engine.ts', typeOnly: false },
        { from: 'src/ui/App.tsx', to: 'src/core/engine.ts', typeOnly: false },
        { from: 'src/ui/App.test.tsx', to: 'src/ui/App.tsx', typeOnly: false },
      ],
      () => ({ count: 3, items: [{ name: 'run', kind: 'function', line: 1 }] }),
    );
    const scene = buildAtlasLayout(atlas);
    expect(scene.placements).toHaveLength(4);
    expect(scene.districts.length).toBeGreaterThanOrEqual(3);
    expect(scene.cycleCount).toBe(1);
    expect(scene.testCount).toBe(1);
    expect(scene.arcs).toHaveLength(4);

    for (const p of scene.placements) {
      for (const v of [
        p.cityX,
        p.cityZ,
        p.cityW,
        p.cityD,
        p.cityH,
        p.cityBaseY,
        p.terrainX,
        p.terrainZ,
        p.terrainW,
        p.terrainD,
        p.terrainH,
        p.terrainBaseY,
      ]) {
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(p.cityH).toBeGreaterThan(0);
      expect(p.terrainW).toBeGreaterThan(0);
      expect(
        sampleTerrainHeight(scene.terrain.heights, scene.terrain.grid, scene.extent, p.terrainX, p.terrainZ),
      ).toBeGreaterThanOrEqual(0);
    }

    for (const arc of scene.arcs) {
      const from = scene.placements[arc.from];
      const to = scene.placements[arc.to];
      expect(arc.city[0]).toBeCloseTo(from.cityX);
      expect(arc.city[1]).toBeCloseTo(from.cityBaseY + from.cityH);
      expect(arc.city[9]).toBeCloseTo(to.cityX);
      expect(arc.terrain[0]).toBeCloseTo(from.terrainX);
      expect(arc.terrain[9]).toBeCloseTo(to.terrainX);
    }
  });

  it('morphs cleanly between 2D orthographic, mid-blend, and 3D perspective without gimbal lock', () => {
    const pitch = 1.545;
    const distance = 60;
    const viewTop = mat4LookAt(
      [0, Math.sin(pitch) * distance, Math.cos(pitch) * distance],
      [0, 1.2, 0],
      [0, Math.cos(pitch), -Math.sin(pitch)],
    );
    for (const mix of [0, 0.5, 1]) {
      const proj = mat4BlendedProjection(0.76, 1.6, distance, mix, 0.5, 400);
      const mvp = mat4Multiply(proj, viewTop);
      const origin = projectPoint(mvp, 0, 0, 0, 1280, 800);
      expect(origin).not.toBeNull();
      expect(Number.isFinite(origin!.x)).toBe(true);
      expect(origin!.x).toBeCloseTo(640, 0);
    }
  });

  it('preserves Atlas view in saved investigation snapshots', () => {
    const saved = capture({ path: 'src/a.ts', view: 'Atlas', line: 1, root: 'src/a.ts', depth: 1 });
    expect(saved.view).toBe('Atlas');
  });
});

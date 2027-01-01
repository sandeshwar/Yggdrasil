import type { AtlasResult } from '../../shared/atlas';
import { languageColor, themes, type Scheme } from '../theme';
import type { AtlasPlacement, AtlasSceneLayout } from './layout';
import { hexToRgb, mat4BlendedProjection, mat4LookAt, mat4Multiply, projectPoint, type Mat4 } from './math';
import {
  ARC_FRAG,
  ARC_VERT,
  BUILDING_FRAG,
  BUILDING_VERT,
  FX_FRAG,
  FX_VERT,
  GROUND_FRAG,
  GROUND_VERT,
  PICK_FRAG,
  PICK_VERT,
  TERRAIN_FRAG,
  TERRAIN_VERT,
} from './shaders';

export type AtlasLens = 'language' | 'coupling' | 'tests' | 'cycles' | 'changes';
export type AtlasLayoutMode = 'city' | 'terrain';
export type AtlasCameraMode = '2d' | '3d';

export type AtlasLayers = {
  arcs: boolean;
  shockwave: boolean;
  agents: boolean;
  traces: boolean;
  boundaries: boolean;
  sentinel: boolean;
  labels: boolean;
};

export type AtlasSentinelArc = {
  from: string;
  to: string;
  kind: 'reinvention' | 'twin';
};

export type AtlasSentinelWarning = {
  path: string;
  kind: 'reinvention' | 'twin' | 'decision' | 'contract';
};

export type AtlasAgentBeacon = {
  actor: string;
  path: string;
  outcome: 'ok' | 'failed' | 'skipped';
  action: string;
  color: string;
  ageMs: number;
};

export type AtlasFence = {
  path: string;
  color: string;
  kind: 'plan' | 'overlap' | 'boundary';
  target?: string;
};

export type AtlasTracePulse = {
  from: string;
  to: string;
  error: boolean;
  speed: number;
};

export type AtlasVisualState = {
  scheme: Scheme;
  lens: AtlasLens;
  layoutMode: AtlasLayoutMode;
  cameraMode: AtlasCameraMode;
  layers: AtlasLayers;
  selectedIndex: number;
  selectedFloor: number; // 0..symbolCount-1 or -1
  hoveredIndex: number;
  blastDepth: Map<number, number>; // nodeIndex -> hop depth (0 = root)
  blastBroken: Set<number>;
  changedFiles: Map<string, 'added' | 'modified' | 'removed'>;
  isolated: Set<number> | null; // null = show all
  lassoed: Set<number>;
  beacons: AtlasAgentBeacon[];
  fences: AtlasFence[];
  tracePulses: AtlasTracePulse[];
  boundaryViolations: { from: string; to: string }[];
  agentCollisions: { from: string; to: string }[];
  sentinelArcs: AtlasSentinelArc[];
  sentinelWarnings: AtlasSentinelWarning[];
};

export type AtlasCallbacks = {
  onHover: (index: number, floor: number) => void;
  onSelect: (index: number, floor: number) => void;
  onLasso: (indices: number[]) => void;
  onStats?: (stats: { fps: number; drawCalls: number; nodes: number; arcs: number }) => void;
  onContextLost?: () => void;
};

type Camera = {
  targetX: number;
  targetZ: number;
  yaw: number;
  pitch: number; // 1.545 = straight down 2D, 0.72 = crisp 3D
  distance: number;
  persp: number; // 0 = ortho, 1 = perspective
};

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Atlas shader allocation failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error('Atlas shader error: ' + log);
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, vert: string, frag: string) {
  const vs = compile(gl, gl.VERTEX_SHADER, vert);
  const fs = compile(gl, gl.FRAGMENT_SHADER, frag);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('Atlas program allocation failed');
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error('Atlas program error: ' + log);
  }
  return prog;
}

function uniformsOf<const K extends readonly string[]>(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram,
  names: K,
): Record<K[number], WebGLUniformLocation | null> {
  const out = {} as Record<K[number], WebGLUniformLocation | null>;
  for (const name of names) out[name as K[number]] = gl.getUniformLocation(prog, name);
  return out;
}

function createUnitBox() {
  // 36 vertices: position (3) + normal (3). Base rests at y = 0, top at y = 1, outward CCW winding.
  const faces: { n: [number, number, number]; v: [number, number, number][] }[] = [
    {
      n: [0, 1, 0],
      v: [
        [-0.5, 1, -0.5],
        [-0.5, 1, 0.5],
        [0.5, 1, 0.5],
        [0.5, 1, -0.5],
      ],
    },
    {
      n: [0, -1, 0],
      v: [
        [-0.5, 0, 0.5],
        [-0.5, 0, -0.5],
        [0.5, 0, -0.5],
        [0.5, 0, 0.5],
      ],
    },
    {
      n: [0, 0, 1],
      v: [
        [-0.5, 0, 0.5],
        [0.5, 0, 0.5],
        [0.5, 1, 0.5],
        [-0.5, 1, 0.5],
      ],
    },
    {
      n: [0, 0, -1],
      v: [
        [0.5, 0, -0.5],
        [-0.5, 0, -0.5],
        [-0.5, 1, -0.5],
        [0.5, 1, -0.5],
      ],
    },
    {
      n: [1, 0, 0],
      v: [
        [0.5, 0, 0.5],
        [0.5, 0, -0.5],
        [0.5, 1, -0.5],
        [0.5, 1, 0.5],
      ],
    },
    {
      n: [-1, 0, 0],
      v: [
        [-0.5, 0, -0.5],
        [-0.5, 0, 0.5],
        [-0.5, 1, 0.5],
        [-0.5, 1, -0.5],
      ],
    },
  ];
  const data = new Float32Array(faces.length * 6 * 6);
  let k = 0;
  for (const { n, v } of faces) {
    for (const idx of [0, 1, 2, 0, 2, 3]) {
      data[k++] = v[idx][0];
      data[k++] = v[idx][1];
      data[k++] = v[idx][2];
      data[k++] = n[0];
      data[k++] = n[1];
      data[k++] = n[2];
    }
  }
  return data;
}

function createRibbon(segments = 24) {
  const data = new Float32Array((segments + 1) * 2 * 2);
  let k = 0;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    data[k++] = t;
    data[k++] = -1;
    data[k++] = t;
    data[k++] = 1;
  }
  return data;
}

function createDiamond() {
  const t = [0, 1, 0],
    b = [0, -1, 0];
  const r = [
    [1, 0, 0],
    [0, 0, 1],
    [-1, 0, 0],
    [0, 0, -1],
  ];
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = r[i],
      c = r[(i + 1) % 4];
    out.push(...t, ...a, ...c, ...b, ...c, ...a);
  }
  return new Float32Array(out);
}

function createQuadXZ() {
  return new Float32Array([
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0, -0.5,
  ]);
}

function createWallQuad() {
  return new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]);
}

function createTerrainMesh(layout: AtlasSceneLayout) {
  const { grid, extent, heights } = layout.terrain;
  const step = extent / (grid - 1);
  const origin = -extent * 0.5;
  const verts = new Float32Array(grid * grid * 6);
  const normalAt = (ix: number, iz: number): [number, number, number] => {
    const l = heights[iz * grid + Math.max(0, ix - 1)];
    const r = heights[iz * grid + Math.min(grid - 1, ix + 1)];
    const d = heights[Math.max(0, iz - 1) * grid + ix];
    const u = heights[Math.min(grid - 1, iz + 1) * grid + ix];
    const nx = l - r;
    const ny = 2 * step;
    const nz = d - u;
    const len = Math.hypot(nx, ny, nz) || 1;
    return [nx / len, ny / len, nz / len];
  };
  let k = 0;
  for (let iz = 0; iz < grid; iz++) {
    for (let ix = 0; ix < grid; ix++) {
      const n = normalAt(ix, iz);
      verts[k++] = origin + ix * step;
      verts[k++] = heights[iz * grid + ix];
      verts[k++] = origin + iz * step;
      verts[k++] = n[0];
      verts[k++] = n[1];
      verts[k++] = n[2];
    }
  }
  const indices = new Uint32Array((grid - 1) * (grid - 1) * 6);
  let p = 0;
  for (let iz = 0; iz < grid - 1; iz++) {
    for (let ix = 0; ix < grid - 1; ix++) {
      const a = iz * grid + ix;
      const b = a + 1;
      const c = a + grid;
      const d = c + 1;
      indices[p++] = a;
      indices[p++] = c;
      indices[p++] = b;
      indices[p++] = b;
      indices[p++] = c;
      indices[p++] = d;
    }
  }
  return { verts, indices };
}

const CYCLE_COLORS = ['#e04f3e', '#d97706', '#9333ea', '#0891b2', '#be185d', '#65a30d'];
const HOP_COLORS_LIGHT = ['#f04416', '#e66e1d', '#d99a1e', '#5974b8'];
const HOP_COLORS_DARK = ['#ff7046', '#ff9447', '#f5c04f', '#8aafff'];

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export class AtlasEngine {
  private readonly gl: WebGL2RenderingContext;
  private readonly labelCtx: CanvasRenderingContext2D;
  private readonly motionMedia = matchMedia('(prefers-reduced-motion: reduce)');
  private reducedMotion = this.motionMedia.matches;
  private readonly callbacks: AtlasCallbacks;
  private readonly ownedBuffers: WebGLBuffer[] = [];

  private atlas?: AtlasResult;
  private layout?: AtlasSceneLayout;
  private state?: AtlasVisualState;
  private placementsByCoupling: AtlasPlacement[] = [];
  private labelCandidates: AtlasPlacement[] = [];
  private directOut = new Set<number>();
  private directIn = new Set<number>();

  // Programs & cached uniform locations (zero getUniformLocation per frame)
  private readonly buildingProg: WebGLProgram;
  private readonly pickProg: WebGLProgram;
  private readonly groundProg: WebGLProgram;
  private readonly terrainProg: WebGLProgram;
  private readonly arcProg: WebGLProgram;
  private readonly fxProg: WebGLProgram;

  private readonly uBuilding;
  private readonly uPick;
  private readonly uGround;
  private readonly uTerrain;
  private readonly uArc;
  private readonly uFx;

  // VAOs & buffers
  private readonly buildingVao: WebGLVertexArrayObject;
  private readonly pickVao: WebGLVertexArrayObject;
  private readonly groundVao: WebGLVertexArrayObject;
  private readonly terrainVao: WebGLVertexArrayObject;
  private readonly arcVao: WebGLVertexArrayObject;
  private readonly sentinelArcVao: WebGLVertexArrayObject;
  private readonly wallVao: WebGLVertexArrayObject;
  private readonly beaconVao: WebGLVertexArrayObject;
  private readonly ringVao: WebGLVertexArrayObject;

  private readonly cityXZWD: WebGLBuffer;
  private readonly cityYH: WebGLBuffer;
  private readonly terrainXZWD: WebGLBuffer;
  private readonly terrainYH: WebGLBuffer;
  private readonly colorBuf: WebGLBuffer;
  private readonly metaBuf: WebGLBuffer;
  private readonly districtBuffers: {
    cityXZWD: WebGLBuffer;
    cityYH: WebGLBuffer;
    color: WebGLBuffer;
    meta: WebGLBuffer;
    count: number;
    vao: WebGLVertexArrayObject;
  };
  private readonly terrainVerts: WebGLBuffer;
  private readonly terrainIdx: WebGLBuffer;
  private terrainIndexCount = 0;

  private readonly arcBuffers: WebGLBuffer[];
  private readonly arcStartBuf: WebGLBuffer;
  private readonly arcEndBuf: WebGLBuffer;
  private readonly arcMetaBuf: WebGLBuffer;
  private readonly ribbonVertexCount: number;
  private arcCount = 0;

  private readonly sentinelArcBuffers: WebGLBuffer[];
  private readonly sentinelArcStartBuf: WebGLBuffer;
  private readonly sentinelArcEndBuf: WebGLBuffer;
  private readonly sentinelArcMetaBuf: WebGLBuffer;
  private sentinelArcCount = 0;

  private readonly fxWallTransform: WebGLBuffer;
  private readonly fxWallScale: WebGLBuffer;
  private readonly fxWallColor: WebGLBuffer;
  private readonly fxWallMeta: WebGLBuffer;
  private wallCount = 0;

  private readonly fxBeaconTransform: WebGLBuffer;
  private readonly fxBeaconScale: WebGLBuffer;
  private readonly fxBeaconColor: WebGLBuffer;
  private readonly fxBeaconMeta: WebGLBuffer;
  private beaconCount = 0;

  private readonly fxRingTransform: WebGLBuffer;
  private readonly fxRingScale: WebGLBuffer;
  private readonly fxRingColor: WebGLBuffer;
  private readonly fxRingMeta: WebGLBuffer;
  private ringCount = 0;

  // Offscreen GPU picking framebuffer
  private pickFb: WebGLFramebuffer | null = null;
  private pickTex: WebGLTexture | null = null;
  private pickDepth: WebGLRenderbuffer | null = null;
  private pickReady = false;
  private pickW = 1;
  private pickH = 1;
  private pickPixel = new Uint8Array(4);

  // Camera & transition state
  private camera: Camera = { targetX: 0, targetZ: 0, yaw: 0.62, pitch: 0.72, distance: 70, persp: 1 };
  private goal: Camera = { ...this.camera };
  private morph = 0;
  private morphGoal = 0;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private viewProj: Mat4 = new Float32Array(16);

  // Interaction
  private lassoActive = false;
  private lassoRect: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private drag: {
    mode: 'orbit' | 'pan' | 'lasso';
    startX: number;
    startY: number;
    x: number;
    y: number;
    moved: boolean;
  } | null = null;
  private hoverQueued = false;
  private lastPointer = { x: -1, y: -1 };
  private lastHover = { index: -1, floor: -1 };

  // Frame loop
  private raf = 0;
  private disposed = false;
  private startTime = performance.now();
  private lastFrame = performance.now();
  private fpsSamples = 0;
  private fpsTimer = performance.now();
  private contextLost = false;
  private dirtyDynamic = true;
  private dirtyPick = true;
  private cachedColorData = new Float32Array(0);
  private cachedMetaData = new Float32Array(0);
  private cachedArcStart = new Float32Array(0);
  private cachedArcEnd = new Float32Array(0);
  private cachedArcMeta = new Float32Array(0);

  constructor(
    private readonly glCanvas: HTMLCanvasElement,
    private readonly labelCanvas: HTMLCanvasElement,
    callbacks: AtlasCallbacks,
  ) {
    const gl = glCanvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 unavailable');
    const ctx = labelCanvas.getContext('2d');
    if (!ctx) throw new Error('2D label canvas unavailable');

    this.gl = gl;
    this.labelCtx = ctx;
    this.callbacks = callbacks;

    this.buildingProg = link(gl, BUILDING_VERT, BUILDING_FRAG);
    this.pickProg = link(gl, PICK_VERT, PICK_FRAG);
    this.groundProg = link(gl, GROUND_VERT, GROUND_FRAG);
    this.terrainProg = link(gl, TERRAIN_VERT, TERRAIN_FRAG);
    this.arcProg = link(gl, ARC_VERT, ARC_FRAG);
    this.fxProg = link(gl, FX_VERT, FX_FRAG);

    this.uBuilding = uniformsOf(gl, this.buildingProg, [
      'uViewProj',
      'uMorph',
      'uTime',
      'uDistrictScale',
      'uHoverSelect',
      'uBgColor',
      'uAccentColor',
      'uInkColor',
      'uSunDir',
      'uFogStart',
      'uFogEnd',
      'uDark',
      'uSelectedFloor',
      'uDetailMix',
      'uReducedMotion',
      'uIsPlinth',
    ] as const);
    this.uPick = uniformsOf(gl, this.pickProg, ['uViewProj', 'uMorph', 'uDistrictScale'] as const);
    this.uGround = uniformsOf(gl, this.groundProg, [
      'uViewProj',
      'uBgColor',
      'uGridColor',
      'uExtent',
      'uMorph',
    ] as const);
    this.uTerrain = uniformsOf(gl, this.terrainProg, [
      'uViewProj',
      'uMorph',
      'uMaxHeight',
      'uExtent',
      'uBgColor',
      'uContourLow',
      'uContourHigh',
      'uSunDir',
    ] as const);
    this.uArc = uniformsOf(gl, this.arcProg, [
      'uViewProj',
      'uViewport',
      'uMorph',
      'uTime',
      'uReducedMotion',
    ] as const);
    this.uFx = uniformsOf(gl, this.fxProg, ['uViewProj', 'uTime', 'uReducedMotion'] as const);

    const makeBuffer = () => {
      const buf = gl.createBuffer()!;
      this.ownedBuffers.push(buf);
      return buf;
    };

    // Shared unit box geometry
    const boxVerts = createUnitBox();
    const boxBuf = makeBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, boxBuf);
    gl.bufferData(gl.ARRAY_BUFFER, boxVerts, gl.STATIC_DRAW);

    this.cityXZWD = makeBuffer();
    this.cityYH = makeBuffer();
    this.terrainXZWD = makeBuffer();
    this.terrainYH = makeBuffer();
    this.colorBuf = makeBuffer();
    this.metaBuf = makeBuffer();

    const bindInstanceAttrs = (includeColorMeta: boolean) => {
      const bind = (loc: number, buf: WebGLBuffer, size: number) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(loc, 1);
      };
      bind(2, this.cityXZWD, 4);
      bind(3, this.cityYH, 2);
      bind(4, this.terrainXZWD, 4);
      bind(5, this.terrainYH, 2);
      if (includeColorMeta) {
        bind(6, this.colorBuf, 4);
        bind(7, this.metaBuf, 4);
      }
    };

    // Building VAO
    this.buildingVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.buildingVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, boxBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    bindInstanceAttrs(true);

    // Pick VAO
    this.pickVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.pickVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, boxBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    bindInstanceAttrs(false);

    // District plinth VAO
    const dVao = gl.createVertexArray()!;
    const dCityXZWD = makeBuffer();
    const dCityYH = makeBuffer();
    const dColor = makeBuffer();
    const dMeta = makeBuffer();
    gl.bindVertexArray(dVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, boxBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    for (const [loc, buf, size] of [
      [2, dCityXZWD, 4],
      [3, dCityYH, 2],
      [4, dCityXZWD, 4],
      [5, dCityYH, 2],
      [6, dColor, 4],
      [7, dMeta, 4],
    ] as const) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(loc, 1);
    }
    this.districtBuffers = {
      cityXZWD: dCityXZWD,
      cityYH: dCityYH,
      color: dColor,
      meta: dMeta,
      count: 0,
      vao: dVao,
    };

    // Ground grid VAO
    this.groundVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.groundVao);
    const groundBuf = makeBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, groundBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-600, -600, 600, -600, 600, 600, -600, -600, 600, 600, -600, 600]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Terrain mesh VAO
    this.terrainVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.terrainVao);
    this.terrainVerts = makeBuffer();
    this.terrainIdx = makeBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVerts);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.terrainIdx);

    // Bundled arc ribbon VAO
    const ribbon = createRibbon(24);
    this.ribbonVertexCount = ribbon.length / 2;
    this.arcVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.arcVao);
    const segBuf = makeBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, ribbon, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.arcBuffers = Array.from({ length: 8 }, () => makeBuffer());
    for (let i = 0; i < 8; i++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.arcBuffers[i]);
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 3, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    this.arcStartBuf = makeBuffer();
    this.arcEndBuf = makeBuffer();
    this.arcMetaBuf = makeBuffer();
    for (const [loc, buf] of [
      [9, this.arcStartBuf],
      [10, this.arcEndBuf],
      [11, this.arcMetaBuf],
    ] as const) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(loc, 1);
    }

    // Dynamic Sentinel overlay arc VAO (violet anti-reinvention + amber dashed twin arcs)
    this.sentinelArcVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.sentinelArcVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, segBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.sentinelArcBuffers = Array.from({ length: 8 }, () => makeBuffer());
    for (let i = 0; i < 8; i++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sentinelArcBuffers[i]);
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 3, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    this.sentinelArcStartBuf = makeBuffer();
    this.sentinelArcEndBuf = makeBuffer();
    this.sentinelArcMetaBuf = makeBuffer();
    for (const [loc, buf] of [
      [9, this.sentinelArcStartBuf],
      [10, this.sentinelArcEndBuf],
      [11, this.sentinelArcMetaBuf],
    ] as const) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(loc, 1);
    }

    // FX VAOs (walls, beacons, ripple rings)
    const makeFxVao = (geom: Float32Array) => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const vb = makeBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, geom, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      const tBuf = makeBuffer();
      const sBuf = makeBuffer();
      const cBuf = makeBuffer();
      const mBuf = makeBuffer();
      for (const [loc, buf, size] of [
        [1, tBuf, 4],
        [2, sBuf, 3],
        [3, cBuf, 4],
        [4, mBuf, 2],
      ] as const) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(loc, 1);
      }
      return { vao, tBuf, sBuf, cBuf, mBuf };
    };
    const wallFx = makeFxVao(createWallQuad());
    this.wallVao = wallFx.vao;
    this.fxWallTransform = wallFx.tBuf;
    this.fxWallScale = wallFx.sBuf;
    this.fxWallColor = wallFx.cBuf;
    this.fxWallMeta = wallFx.mBuf;

    const beaconFx = makeFxVao(createDiamond());
    this.beaconVao = beaconFx.vao;
    this.fxBeaconTransform = beaconFx.tBuf;
    this.fxBeaconScale = beaconFx.sBuf;
    this.fxBeaconColor = beaconFx.cBuf;
    this.fxBeaconMeta = beaconFx.mBuf;

    const ringFx = makeFxVao(createQuadXZ());
    this.ringVao = ringFx.vao;
    this.fxRingTransform = ringFx.tBuf;
    this.fxRingScale = ringFx.sBuf;
    this.fxRingColor = ringFx.cBuf;
    this.fxRingMeta = ringFx.mBuf;

    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    this.motionMedia.addEventListener('change', this.onMotionChange);
    this.glCanvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.glCanvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.glCanvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('blur', this.onPointerCancel);
    this.glCanvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.glCanvas.addEventListener('pointerleave', this.onPointerLeave);
  }

  private onMotionChange = (e: MediaQueryListEvent) => {
    this.reducedMotion = e.matches;
    this.startLoop();
  };

  private handleContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.drag = null;
    this.lassoRect = null;
    this.callbacks.onContextLost?.();
  };

  private handleContextRestored = () => {
    this.contextLost = false;
    this.callbacks.onContextLost?.();
  };

  setData(atlas: AtlasResult, layout: AtlasSceneLayout, state: AtlasVisualState, preserveCamera = false) {
    this.atlas = atlas;
    this.layout = layout;
    this.state = state;
    this.morphGoal = state.layoutMode === 'terrain' ? 1 : 0;
    if (!preserveCamera) this.morph = this.morphGoal;
    this.placementsByCoupling = [...layout.placements].sort(
      (a, b) => b.coupling - a.coupling || a.index - b.index,
    );
    this.uploadStaticBuffers();
    this.dirtyDynamic = true;
    this.dirtyPick = true;
    if (!preserveCamera) this.fitCamera(true);
    this.startLoop();
  }

  updateState(state: AtlasVisualState) {
    const prevCam = this.state?.cameraMode;
    const prevLayout = this.state?.layoutMode;
    this.state = state;
    if (prevCam !== state.cameraMode) {
      if (state.cameraMode === '2d') {
        this.goal.pitch = 1.545;
        this.goal.yaw = 0;
        this.goal.persp = 0;
      } else {
        this.goal.pitch = Math.max(0.45, this.goal.pitch > 1.32 ? 0.72 : this.goal.pitch);
        this.goal.yaw = Math.abs(this.goal.yaw) < 0.05 ? 0.62 : this.goal.yaw;
        this.goal.persp = 1;
      }
      this.dirtyPick = true;
    }
    if (prevLayout !== state.layoutMode) {
      this.morphGoal = state.layoutMode === 'terrain' ? 1 : 0;
      this.dirtyPick = true;
    }
    this.dirtyDynamic = true;
    this.startLoop();
  }

  setLassoMode(active: boolean) {
    this.lassoActive = active;
    if (!active) {
      this.lassoRect = null;
      this.startLoop();
    }
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const pxW = Math.floor(this.width * this.dpr);
    const pxH = Math.floor(this.height * this.dpr);
    if (this.glCanvas.width !== pxW || this.glCanvas.height !== pxH) {
      this.glCanvas.width = pxW;
      this.glCanvas.height = pxH;
      this.labelCanvas.width = pxW;
      this.labelCanvas.height = pxH;
      this.setupPickFramebuffer(this.width, this.height);
      this.dirtyPick = true;
      this.startLoop();
    }
  }

  fitCamera(instant = false) {
    if (!this.layout) return;
    const is2d = this.state?.cameraMode === '2d';
    const dist = Math.max(22, this.layout.extent * (is2d ? 1.62 : 1.34));
    // Shift framing slightly so the full city clears the floating right-hand card.
    this.goal.targetX = this.layout.extent * (is2d ? 0.14 : 0.1);
    this.goal.targetZ = 0;
    this.goal.distance = dist;
    if (is2d) {
      this.goal.pitch = 1.545;
      this.goal.yaw = 0;
      this.goal.persp = 0;
    } else {
      this.goal.pitch = 0.72;
      this.goal.yaw = 0.62;
      this.goal.persp = 1;
    }
    if (instant) this.camera = { ...this.goal };
    this.dirtyPick = true;
    this.startLoop();
  }

  resetCamera() {
    this.fitCamera(false);
  }

  zoom(factor: number) {
    if (!this.layout) return;
    this.goal.distance = Math.max(5, Math.min(this.layout.extent * 3.2, this.goal.distance * factor));
    this.dirtyPick = true;
    this.startLoop();
  }

  nudgeCamera(dx: number, dy: number, orbit: boolean) {
    if (!this.layout) return;
    if (orbit && this.state?.cameraMode === '3d') {
      this.goal.yaw -= dx * 0.14;
      this.goal.pitch = Math.max(0.12, Math.min(1.52, this.goal.pitch + dy * 0.12));
    } else {
      const step = this.camera.distance * 0.08;
      const sy = Math.sin(this.camera.yaw);
      const cy = Math.cos(this.camera.yaw);
      const clamp = this.layout.extent * 0.95;
      this.goal.targetX = Math.max(-clamp, Math.min(clamp, this.goal.targetX + (dx * cy + dy * sy) * step));
      this.goal.targetZ = Math.max(-clamp, Math.min(clamp, this.goal.targetZ + (-dx * sy + dy * cy) * step));
    }
    this.dirtyPick = true;
    this.startLoop();
  }

  flyTo(index: number) {
    if (!this.layout || index < 0 || index >= this.layout.placements.length) return;
    const p = this.layout.placements[index];
    const m = this.morphGoal;
    this.goal.targetX = p.cityX * (1 - m) + p.terrainX * m;
    this.goal.targetZ = p.cityZ * (1 - m) + p.terrainZ * m;
    const size = Math.max(p.cityW, p.cityD, p.cityH);
    this.goal.distance = Math.max(10, Math.min(this.layout.extent * 0.75, Math.max(12, size * 3.2)));
    this.dirtyPick = true;
    this.startLoop();
  }

  private setupPickFramebuffer(w: number, h: number) {
    const gl = this.gl;
    if (this.pickFb) gl.deleteFramebuffer(this.pickFb);
    if (this.pickTex) gl.deleteTexture(this.pickTex);
    if (this.pickDepth) gl.deleteRenderbuffer(this.pickDepth);
    this.pickW = Math.max(1, w);
    this.pickH = Math.max(1, h);
    this.pickTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.pickTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.pickW, this.pickH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.pickDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, this.pickW, this.pickH);

    this.pickFb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.pickTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.pickDepth);
    this.pickReady = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private uploadStaticBuffers() {
    if (!this.layout) return;
    const gl = this.gl;
    const { placements, districts, arcs } = this.layout;
    const n = placements.length;

    const cXZWD = new Float32Array(n * 4);
    const cYH = new Float32Array(n * 2);
    const tXZWD = new Float32Array(n * 4);
    const tYH = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const p = placements[i];
      cXZWD[i * 4] = p.cityX;
      cXZWD[i * 4 + 1] = p.cityZ;
      cXZWD[i * 4 + 2] = p.cityW;
      cXZWD[i * 4 + 3] = p.cityD;
      cYH[i * 2] = p.cityBaseY;
      cYH[i * 2 + 1] = p.cityH;
      tXZWD[i * 4] = p.terrainX;
      tXZWD[i * 4 + 1] = p.terrainZ;
      tXZWD[i * 4 + 2] = p.terrainW;
      tXZWD[i * 4 + 3] = p.terrainD;
      tYH[i * 2] = p.terrainBaseY;
      tYH[i * 2 + 1] = p.terrainH;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cityXZWD);
    gl.bufferData(gl.ARRAY_BUFFER, cXZWD, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cityYH);
    gl.bufferData(gl.ARRAY_BUFFER, cYH, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainXZWD);
    gl.bufferData(gl.ARRAY_BUFFER, tXZWD, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainYH);
    gl.bufferData(gl.ARRAY_BUFFER, tYH, gl.STATIC_DRAW);

    this.cachedColorData = new Float32Array(n * 4);
    this.cachedMetaData = new Float32Array(n * 4);

    // District plinth pads (skip root depth 0 so drafting grid stays crisp underneath).
    const shownDistricts = districts.filter((d) => d.depth > 0 && d.depth <= 3);
    const dn = shownDistricts.length;
    const dXZWD = new Float32Array(dn * 4);
    const dYH = new Float32Array(dn * 2);
    const dMeta = new Float32Array(dn * 4);
    for (let i = 0; i < dn; i++) {
      const d = shownDistricts[i];
      dXZWD[i * 4] = d.x;
      dXZWD[i * 4 + 1] = d.z;
      dXZWD[i * 4 + 2] = Math.max(0.2, d.w - 0.12);
      dXZWD[i * 4 + 3] = Math.max(0.2, d.d - 0.12);
      dYH[i * 2] = (d.depth - 1) * 0.24;
      dYH[i * 2 + 1] = 0.22;
      dMeta[i * 4] = 1;
      dMeta[i * 4 + 1] = -1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.districtBuffers.cityXZWD);
    gl.bufferData(gl.ARRAY_BUFFER, dXZWD, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.districtBuffers.cityYH);
    gl.bufferData(gl.ARRAY_BUFFER, dYH, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.districtBuffers.meta);
    gl.bufferData(gl.ARRAY_BUFFER, dMeta, gl.STATIC_DRAW);
    this.districtBuffers.count = dn;

    // Terrain mesh
    const mesh = createTerrainMesh(this.layout);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVerts);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.verts, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.terrainIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    this.terrainIndexCount = mesh.indices.length;

    // Bundled arc endpoints (static geometry in both City and Terrain space)
    const an = arcs.length;
    this.arcCount = an;
    const pts: Float32Array[] = Array.from({ length: 8 }, () => new Float32Array(an * 3));
    for (let i = 0; i < an; i++) {
      const a = arcs[i];
      for (let k = 0; k < 4; k++) {
        pts[k][i * 3] = a.city[k * 3];
        pts[k][i * 3 + 1] = a.city[k * 3 + 1];
        pts[k][i * 3 + 2] = a.city[k * 3 + 2];
        pts[k + 4][i * 3] = a.terrain[k * 3];
        pts[k + 4][i * 3 + 1] = a.terrain[k * 3 + 1];
        pts[k + 4][i * 3 + 2] = a.terrain[k * 3 + 2];
      }
    }
    for (let k = 0; k < 8; k++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.arcBuffers[k]);
      gl.bufferData(gl.ARRAY_BUFFER, pts[k], gl.STATIC_DRAW);
    }
    this.cachedArcStart = new Float32Array(an * 4);
    this.cachedArcEnd = new Float32Array(an * 4);
    this.cachedArcMeta = new Float32Array(an * 4);
  }

  private uploadFxInstances(m: number) {
    if (!this.layout || !this.state) return;
    const gl = this.gl;
    const { layers, scheme } = this.state;
    const dark = scheme === 'dark';
    const errRgb = hexToRgb(dark ? '#ff5c5c' : '#d92626');
    const { placements, indexByPath } = this.layout;
    const easeM = m * m * (3 - 2 * m);

    const posOf = (idx: number) => {
      const p = placements[idx];
      return {
        x: p.cityX * (1 - easeM) + p.terrainX * easeM,
        z: p.cityZ * (1 - easeM) + p.terrainZ * easeM,
        y: p.cityBaseY * (1 - easeM) + p.terrainBaseY * easeM,
        w: p.cityW * (1 - easeM) + p.terrainW * easeM,
        d: p.cityD * (1 - easeM) + p.terrainD * easeM,
        h: p.cityH * (1 - easeM) + p.terrainH * easeM,
      };
    };

    const wallT: number[] = [],
      wallS: number[] = [],
      wallC: number[] = [],
      wallM: number[] = [];
    const pushBoxFence = (idx: number, rgb: [number, number, number], alpha: number, height: number) => {
      const b = posOf(idx);
      const hw = b.w * 0.5 + 0.45;
      const hd = b.d * 0.5 + 0.45;
      const sides: [number, number, number, number][] = [
        [b.x, b.z + hd, 0, hw * 2],
        [b.x, b.z - hd, Math.PI, hw * 2],
        [b.x + hw, b.z, Math.PI / 2, hd * 2],
        [b.x - hw, b.z, -Math.PI / 2, hd * 2],
      ];
      for (const [cx, cz, yaw, len] of sides) {
        wallT.push(cx, b.y, cz, yaw);
        wallS.push(len, height, 1);
        wallC.push(rgb[0], rgb[1], rgb[2], alpha);
        wallM.push(0, 0);
      }
    };

    if (layers.agents || layers.boundaries) {
      for (const fence of this.state.fences) {
        if (fence.kind === 'boundary' && !layers.boundaries) continue;
        if (fence.kind !== 'boundary' && !layers.agents) continue;
        const idx = indexByPath.get(fence.path);
        if (idx === undefined) continue;
        pushBoxFence(idx, hexToRgb(fence.color), fence.kind === 'overlap' ? 0.92 : 0.72, posOf(idx).h + 1.1);
      }
    }

    if (layers.boundaries) {
      for (const v of this.state.boundaryViolations.slice(0, 40)) {
        const a = indexByPath.get(v.from);
        const b = indexByPath.get(v.to);
        if (a === undefined || b === undefined) continue;
        const pa = posOf(a),
          pb = posOf(b);
        const mx = (pa.x + pb.x) * 0.5;
        const mz = (pa.z + pb.z) * 0.5;
        const yaw = Math.atan2(pb.x - pa.x, pb.z - pa.z);
        wallT.push(mx, Math.min(pa.y, pb.y), mz, yaw);
        wallS.push(4.2, Math.max(pa.h, pb.h) + 2.2, 1);
        wallC.push(errRgb[0], errRgb[1], errRgb[2], 0.85);
        wallM.push(0, 0);
      }
    }

    this.wallCount = wallT.length / 4;
    if (this.wallCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxWallTransform);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wallT), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxWallScale);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wallS), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxWallColor);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wallC), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxWallMeta);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wallM), gl.DYNAMIC_DRAW);
    }

    const beaT: number[] = [],
      beaS: number[] = [],
      beaC: number[] = [],
      beaM: number[] = [];
    const ringT: number[] = [],
      ringS: number[] = [],
      ringC: number[] = [],
      ringM: number[] = [];
    if (layers.agents) {
      this.state.beacons.forEach((b, k) => {
        const idx = indexByPath.get(b.path);
        if (idx === undefined) return;
        const pos = posOf(idx);
        const rgb = b.outcome === 'failed' ? errRgb : hexToRgb(b.color);
        beaT.push(pos.x, pos.y + pos.h + 1.85, pos.z, 0);
        beaS.push(0.55, 0.88, 0.55);
        beaC.push(rgb[0], rgb[1], rgb[2], 0.96);
        beaM.push(1, k * 1.13);

        ringT.push(pos.x, pos.y + pos.h + 0.08, pos.z, 0);
        ringS.push(pos.w * 1.35 + 1.5, 1, pos.d * 1.35 + 1.5);
        ringC.push(rgb[0], rgb[1], rgb[2], 0.88);
        ringM.push(2, k * 0.41);
      });
    }
    if (layers.sentinel) {
      const reinvRgb = hexToRgb(dark ? '#d09ffb' : '#9b51e0');
      const twinRgb = hexToRgb(dark ? '#f6bd55' : '#d97706');
      const decRgb = hexToRgb(dark ? '#60a5fa' : '#2563eb');
      const seenRing = new Set<string>();
      this.state.sentinelWarnings.forEach((w, k) => {
        const idx = indexByPath.get(w.path);
        if (idx === undefined || seenRing.has(w.path)) return;
        seenRing.add(w.path);
        const pos = posOf(idx);
        const rgb =
          w.kind === 'reinvention'
            ? reinvRgb
            : w.kind === 'twin'
              ? twinRgb
              : w.kind === 'decision'
                ? decRgb
                : errRgb;
        ringT.push(pos.x, pos.y + pos.h + 0.1, pos.z, 0);
        ringS.push(pos.w * 1.4 + 1.6, 1, pos.d * 1.4 + 1.6);
        ringC.push(rgb[0], rgb[1], rgb[2], 0.86);
        ringM.push(2, k * 0.37 + 0.15);
      });
    }
    this.beaconCount = beaT.length / 4;
    if (this.beaconCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxBeaconTransform);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(beaT), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxBeaconScale);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(beaS), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxBeaconColor);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(beaC), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxBeaconMeta);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(beaM), gl.DYNAMIC_DRAW);
    }
    this.ringCount = ringT.length / 4;
    if (this.ringCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxRingTransform);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ringT), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxRingScale);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ringS), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxRingColor);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ringC), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fxRingMeta);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ringM), gl.DYNAMIC_DRAW);
    }
  }

  private uploadDynamicBuffers() {
    if (!this.atlas || !this.layout || !this.state) return;
    const gl = this.gl;
    const { scheme, lens, layers, selectedIndex, hoveredIndex, blastDepth, isolated, lassoed, changedFiles } =
      this.state;
    const theme = themes[scheme];
    const dark = scheme === 'dark';
    const bgRgb = hexToRgb(theme.paper);
    const neutralRgb = hexToRgb(dark ? '#38403c' : '#c6cbc2');
    const signalRgb = hexToRgb(theme.signal);
    const callerRgb = hexToRgb(theme.caller);
    const testRgb = hexToRgb(dark ? '#5fd4a0' : '#18794e');
    const addedRgb = hexToRgb(dark ? '#52d18c' : '#1f844e');
    const modRgb = hexToRgb(dark ? '#f5b841' : '#c97706');
    const remRgb = hexToRgb(dark ? '#ff6b6b' : '#c92a2a');
    const hopPalette = (dark ? HOP_COLORS_DARK : HOP_COLORS_LIGHT).map(hexToRgb);

    const { placements, districts, arcs, maxCoupling } = this.layout;
    const n = placements.length;
    const colors = this.cachedColorData;
    const meta = this.cachedMetaData;

    const focusIdx = hoveredIndex >= 0 ? hoveredIndex : selectedIndex;
    const hasBlast = layers.shockwave && blastDepth.size > 0;
    const hasFocus = focusIdx >= 0;

    this.directOut.clear();
    this.directIn.clear();
    if (hasFocus) {
      for (const a of arcs) {
        if (a.from === focusIdx) this.directOut.add(a.to);
        if (a.to === focusIdx) this.directIn.add(a.from);
      }
    }

    for (let i = 0; i < n; i++) {
      const p = placements[i];
      const file = this.atlas.nodes[i];
      let rgb: [number, number, number];
      let alpha = 1.0;

      if (lens === 'coupling') {
        const t = Math.log2(1 + p.coupling) / Math.log2(1 + maxCoupling);
        rgb = dark
          ? mixRgb(hexToRgb('#2d3e50'), hexToRgb('#ff784f'), t)
          : mixRgb(hexToRgb('#d7dee0'), hexToRgb('#d93b14'), t);
      } else if (lens === 'tests') {
        rgb = p.isTest ? testRgb : mixRgb(neutralRgb, bgRgb, 0.25);
      } else if (lens === 'cycles') {
        rgb =
          p.cycleGroup >= 0
            ? hexToRgb(CYCLE_COLORS[p.cycleGroup % CYCLE_COLORS.length])
            : mixRgb(neutralRgb, bgRgb, 0.28);
      } else if (lens === 'changes') {
        const kind = changedFiles.get(file.path);
        rgb =
          kind === 'added'
            ? addedRgb
            : kind === 'modified'
              ? modRgb
              : kind === 'removed'
                ? remRgb
                : mixRgb(neutralRgb, bgRgb, 0.3);
      } else {
        rgb = hexToRgb(languageColor(file.language, scheme));
      }

      let hopDelay = -1;
      if (hasBlast && blastDepth.has(i)) {
        const d = blastDepth.get(i)!;
        hopDelay = d;
        const c = hopPalette[Math.min(d, hopPalette.length - 1)];
        rgb = p.isTest && d > 0 ? mixRgb(c, testRgb, 0.55) : mixRgb(rgb, c, d === 0 ? 0.85 : 0.72);
      } else if (hasBlast) {
        rgb = mixRgb(rgb, bgRgb, dark ? 0.68 : 0.64);
      }

      if (!hasBlast && hasFocus && i !== focusIdx) {
        if (this.directOut.has(i)) rgb = mixRgb(rgb, signalRgb, 0.48);
        else if (this.directIn.has(i)) rgb = mixRgb(rgb, callerRgb, 0.52);
        else rgb = mixRgb(rgb, bgRgb, dark ? 0.56 : 0.54);
      }

      if (lassoed.has(i)) rgb = mixRgb(rgb, signalRgb, 0.55);
      if (isolated && !isolated.has(i)) alpha = 0.12;

      colors[i * 4] = rgb[0];
      colors[i * 4 + 1] = rgb[1];
      colors[i * 4 + 2] = rgb[2];
      colors[i * 4 + 3] = alpha;

      meta[i * 4] = p.floors;
      meta[i * 4 + 1] = hopDelay;
      meta[i * 4 + 2] = p.isTest ? 1 : p.cycleGroup >= 0 ? 2 : 0;
      meta[i * 4 + 3] = ((i * 2654435761) >>> 0) / 4294967295;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, meta, gl.DYNAMIC_DRAW);

    // Precompute top label candidates once per state update (never sort all N nodes at 60fps!).
    const topLabels: AtlasPlacement[] = [];
    const seenLabels = new Set<number>();
    if (hasBlast) {
      const blastSorted = [...blastDepth.entries()].sort((a, b) => a[1] - b[1]).slice(0, 18);
      for (const [idx] of blastSorted) {
        if (idx < n && !seenLabels.has(idx)) {
          seenLabels.add(idx);
          topLabels.push(placements[idx]);
        }
      }
    }
    for (const p of this.placementsByCoupling) {
      if (topLabels.length >= 28) break;
      if (seenLabels.has(p.index)) continue;
      if (isolated && !isolated.has(p.index)) continue;
      seenLabels.add(p.index);
      topLabels.push(p);
    }
    this.labelCandidates = topLabels;

    // Update district plinth colors matching scheme.
    const shownDistricts = districts.filter((d) => d.depth > 0 && d.depth <= 3);
    const dColor = new Float32Array(shownDistricts.length * 4);
    const basePlinth = hexToRgb(dark ? '#212624' : '#e8ebe4');
    const deepPlinth = hexToRgb(dark ? '#2e3531' : '#d5d9d0');
    for (let i = 0; i < shownDistricts.length; i++) {
      const t = Math.min(1, (shownDistricts[i].depth - 1) / 2);
      const rgb = mixRgb(basePlinth, deepPlinth, t);
      dColor[i * 4] = rgb[0];
      dColor[i * 4 + 1] = rgb[1];
      dColor[i * 4 + 2] = rgb[2];
      dColor[i * 4 + 3] = 0.94;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.districtBuffers.color);
    gl.bufferData(gl.ARRAY_BUFFER, dColor, gl.DYNAMIC_DRAW);

    // Update bundled arcs with dynamic opacity, colors & traveling pulses.
    const aStart = this.cachedArcStart;
    const aEnd = this.cachedArcEnd;
    const aMeta = this.cachedArcMeta;
    const traceMap = new Map<string, AtlasTracePulse>();
    if (layers.traces) {
      for (const pulse of this.state.tracePulses) traceMap.set(pulse.from + '\0' + pulse.to, pulse);
    }
    const collisionSet = new Set<string>();
    if (layers.agents) {
      for (const col of this.state.agentCollisions) collisionSet.add(col.from + '\0' + col.to);
    }
    const violationSet = new Set<string>();
    if (layers.boundaries) {
      for (const v of this.state.boundaryViolations) violationSet.add(v.from + '\0' + v.to);
    }
    const errRgb = hexToRgb(dark ? '#ff5c5c' : '#d92626');
    const traceRgb = hexToRgb(dark ? '#69db7c' : '#1b8a5a');

    for (let i = 0; i < arcs.length; i++) {
      const a = arcs[i];
      const fPath = this.atlas.nodes[a.from].path;
      const tPath = this.atlas.nodes[a.to].path;
      const key = fPath + '\0' + tPath;
      const revKey = tPath + '\0' + fPath;
      const pulse = traceMap.get(key) ?? traceMap.get(revKey);
      const isCollision = collisionSet.has(key) || collisionSet.has(revKey);
      const isViolation = violationSet.has(key);
      const isBlastArc = hasBlast && blastDepth.has(a.from) && blastDepth.has(a.to);
      const touchesFocus = hasFocus && (a.from === focusIdx || a.to === focusIdx);

      let sRgb = neutralRgb;
      let eRgb = neutralRgb;
      let opacity = 0;
      let width = 1.15 + Math.min(2.2, Math.log2(a.weight) * 0.65);
      let pulseSpeed = 0;
      let active = 0;

      if (isolated && (!isolated.has(a.from) || !isolated.has(a.to))) {
        opacity = 0;
      } else if (isCollision || isViolation) {
        sRgb = errRgb;
        eRgb = errRgb;
        opacity = 0.92;
        width = 2.8;
        pulseSpeed = 0.95;
        active = 1;
      } else if (pulse) {
        sRgb = pulse.error ? errRgb : traceRgb;
        eRgb = pulse.error ? errRgb : callerRgb;
        opacity = 0.88;
        width = 2.6;
        pulseSpeed = pulse.speed;
        active = 1;
      } else if (isBlastArc) {
        const dFrom = blastDepth.get(a.from)!;
        const dTo = blastDepth.get(a.to)!;
        if (dFrom === dTo + 1 || dTo === dFrom + 1) {
          sRgb = signalRgb;
          eRgb = callerRgb;
          opacity = 0.78;
          width = 2.2;
          pulseSpeed = 0.55;
          active = 1;
        } else {
          opacity = 0.14;
        }
      } else if (touchesFocus) {
        const outgoing = a.from === focusIdx;
        sRgb = outgoing ? signalRgb : callerRgb;
        eRgb = outgoing ? mixRgb(signalRgb, callerRgb, 0.25) : mixRgb(callerRgb, signalRgb, 0.2);
        opacity = 0.86;
        width = 2.4;
        pulseSpeed = 0.35;
        active = 0.7;
      } else if (layers.arcs) {
        if (
          lens === 'cycles' &&
          placements[a.from].cycleGroup >= 0 &&
          placements[a.from].cycleGroup === placements[a.to].cycleGroup
        ) {
          sRgb = hexToRgb(CYCLE_COLORS[placements[a.from].cycleGroup % CYCLE_COLORS.length]);
          eRgb = sRgb;
          opacity = 0.55;
          width = 1.9;
        } else {
          sRgb = mixRgb(neutralRgb, signalRgb, 0.22);
          eRgb = mixRgb(neutralRgb, callerRgb, 0.28);
          const densityScale = Math.max(0.06, Math.min(0.32, 32 / Math.max(40, arcs.length)));
          opacity = (hasFocus || hasBlast ? densityScale * 0.35 : densityScale) * (a.typeOnly ? 0.65 : 1);
        }
      }

      aStart[i * 4] = sRgb[0];
      aStart[i * 4 + 1] = sRgb[1];
      aStart[i * 4 + 2] = sRgb[2];
      aStart[i * 4 + 3] = width;
      aEnd[i * 4] = eRgb[0];
      aEnd[i * 4 + 1] = eRgb[1];
      aEnd[i * 4 + 2] = eRgb[2];
      aEnd[i * 4 + 3] = opacity;
      aMeta[i * 4] = a.typeOnly ? 1 : 0;
      aMeta[i * 4 + 1] = pulseSpeed;
      aMeta[i * 4 + 2] = (i * 0.37) % 1;
      aMeta[i * 4 + 3] = active;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.arcStartBuf);
    gl.bufferData(gl.ARRAY_BUFFER, aStart, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.arcEndBuf);
    gl.bufferData(gl.ARRAY_BUFFER, aEnd, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.arcMetaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, aMeta, gl.DYNAMIC_DRAW);

    // Upload dynamic Sentinel overlay arcs (violet anti-reinvention + amber dashed forgotten twins)
    const sArcs = layers.sentinel
      ? this.state.sentinelArcs
          .map((a) => ({
            from: this.layout!.indexByPath.get(a.from),
            to: this.layout!.indexByPath.get(a.to),
            kind: a.kind,
          }))
          .filter(
            (a): a is { from: number; to: number; kind: 'reinvention' | 'twin' } =>
              a.from !== undefined && a.to !== undefined && a.from !== a.to,
          )
      : [];
    this.sentinelArcCount = sArcs.length;
    if (sArcs.length) {
      const sn = sArcs.length;
      const pts: Float32Array[] = Array.from({ length: 8 }, () => new Float32Array(sn * 3));
      const sStart = new Float32Array(sn * 4);
      const sEnd = new Float32Array(sn * 4);
      const sMeta = new Float32Array(sn * 4);
      const reinvStart = hexToRgb(dark ? '#d09ffb' : '#9b51e0');
      const reinvEnd = hexToRgb(dark ? '#f0abfc' : '#c026d3');
      const twinStart = hexToRgb(dark ? '#f6bd55' : '#d97706');
      const twinEnd = hexToRgb(dark ? '#fde047' : '#f59e0b');
      const writeCurve = (
        offset: number,
        idx: number,
        x0: number,
        y0: number,
        z0: number,
        x3: number,
        y3: number,
        z3: number,
      ) => {
        const dist = Math.hypot(x3 - x0, z3 - z0);
        const lift = Math.max(4.5, Math.min(20, dist * 0.42));
        const topY = Math.max(y0, y3) + lift;
        const coords = [
          [x0, y0, z0],
          [x0 + (x3 - x0) * 0.28, topY, z0 + (z3 - z0) * 0.28],
          [x0 + (x3 - x0) * 0.72, topY, z0 + (z3 - z0) * 0.72],
          [x3, y3, z3],
        ];
        for (let k = 0; k < 4; k++) {
          pts[offset + k][idx * 3] = coords[k][0];
          pts[offset + k][idx * 3 + 1] = coords[k][1];
          pts[offset + k][idx * 3 + 2] = coords[k][2];
        }
      };
      for (let i = 0; i < sn; i++) {
        const a = sArcs[i];
        const pf = placements[a.from];
        const pt = placements[a.to];
        writeCurve(
          0,
          i,
          pf.cityX,
          pf.cityBaseY + pf.cityH,
          pf.cityZ,
          pt.cityX,
          pt.cityBaseY + pt.cityH,
          pt.cityZ,
        );
        writeCurve(
          4,
          i,
          pf.terrainX,
          pf.terrainBaseY + pf.terrainH,
          pf.terrainZ,
          pt.terrainX,
          pt.terrainBaseY + pt.terrainH,
          pt.terrainZ,
        );
        const isReinv = a.kind === 'reinvention';
        const c0 = isReinv ? reinvStart : twinStart;
        const c1 = isReinv ? reinvEnd : twinEnd;
        sStart[i * 4] = c0[0];
        sStart[i * 4 + 1] = c0[1];
        sStart[i * 4 + 2] = c0[2];
        sStart[i * 4 + 3] = isReinv ? 3.1 : 2.6;
        sEnd[i * 4] = c1[0];
        sEnd[i * 4 + 1] = c1[1];
        sEnd[i * 4 + 2] = c1[2];
        sEnd[i * 4 + 3] = isReinv ? 0.94 : 0.88;
        sMeta[i * 4] = isReinv ? 0 : 1; // dashed for forgotten co-change twins
        sMeta[i * 4 + 1] = isReinv ? 0.65 : 0.45;
        sMeta[i * 4 + 2] = (i * 0.29) % 1;
        sMeta[i * 4 + 3] = 1;
      }
      for (let k = 0; k < 8; k++) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.sentinelArcBuffers[k]);
        gl.bufferData(gl.ARRAY_BUFFER, pts[k], gl.DYNAMIC_DRAW);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sentinelArcStartBuf);
      gl.bufferData(gl.ARRAY_BUFFER, sStart, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sentinelArcEndBuf);
      gl.bufferData(gl.ARRAY_BUFFER, sEnd, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sentinelArcMetaBuf);
      gl.bufferData(gl.ARRAY_BUFFER, sMeta, gl.DYNAMIC_DRAW);
    }

    this.uploadFxInstances(this.morph);
    this.dirtyDynamic = false;
  }

  private computeViewProj() {
    if (!this.layout) return;
    const { targetX, targetZ, yaw, pitch, distance, persp } = this.camera;
    const clampedPitch = Math.max(0.08, Math.min(1.565, pitch));
    const cp = Math.cos(clampedPitch);
    const sp = Math.sin(clampedPitch);
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);
    const eyeX = targetX + sy * cp * distance;
    const eyeY = sp * distance;
    const eyeZ = targetZ + cy * cp * distance;
    const upX = -sy * sp;
    const upY = cp;
    const upZ = -cy * sp;
    const aspect = this.width / Math.max(1, this.height);
    const far = Math.max(400, this.layout.extent * 6);
    const proj = mat4BlendedProjection(0.76, aspect, distance, persp, 0.5, far);
    const view = mat4LookAt([eyeX, eyeY, eyeZ], [targetX, 1.2, targetZ], [upX, upY, upZ]);
    this.viewProj = mat4Multiply(proj, view);
  }

  private renderPickPass() {
    const gl = this.gl;
    if (!this.pickFb || !this.pickReady || !this.layout || !this.layout.placements.length) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFb);
    gl.viewport(0, 0, this.pickW, this.pickH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);
    gl.useProgram(this.pickProg);
    gl.uniformMatrix4fv(this.uPick.uViewProj, false, this.viewProj);
    gl.uniform1f(this.uPick.uMorph, this.morph);
    gl.uniform1f(this.uPick.uDistrictScale, 1);
    gl.bindVertexArray(this.pickVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, this.layout.placements.length);
    gl.bindVertexArray(null);
    gl.enable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.dirtyPick = false;
  }

  private pickAt(clientX: number, clientY: number): { index: number; floor: number } {
    if (!this.atlas || !this.pickFb || !this.pickReady || !this.atlas.nodes.length) {
      return { index: -1, floor: -1 };
    }
    const rect = this.glCanvas.getBoundingClientRect();
    const x = Math.floor(((clientX - rect.left) / Math.max(1, rect.width)) * this.pickW);
    const y = Math.floor((1 - (clientY - rect.top) / Math.max(1, rect.height)) * this.pickH);
    if (x < 0 || y < 0 || x >= this.pickW || y >= this.pickH) return { index: -1, floor: -1 };
    if (this.dirtyPick) this.renderPickPass();
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFb);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pickPixel);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const id = this.pickPixel[0] + (this.pickPixel[1] << 8) + (this.pickPixel[2] << 16) - 1;
    if (id < 0 || id >= this.atlas.nodes.length) return { index: -1, floor: -1 };
    const floors = this.atlas.nodes[id].symbols.length;
    const floor = floors > 0 ? Math.min(floors - 1, Math.floor((this.pickPixel[3] / 255) * floors)) : -1;
    return { index: id, floor };
  }

  private startLoop() {
    if (this.raf || this.disposed) return;
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.raf = 0;
    if (this.disposed || this.contextLost || !this.layout || !this.state || !this.atlas) return;

    const curDpr = Math.min(2, window.devicePixelRatio || 1);
    if (curDpr !== this.dpr) this.resize(this.width, this.height);

    const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const time = (now - this.startTime) / 1000;

    const k = this.reducedMotion ? 1 : 1 - Math.exp(-dt * 11);
    const movingCam =
      Math.abs(this.goal.targetX - this.camera.targetX) > 0.01 ||
      Math.abs(this.goal.targetZ - this.camera.targetZ) > 0.01 ||
      Math.abs(this.goal.yaw - this.camera.yaw) > 0.001 ||
      Math.abs(this.goal.pitch - this.camera.pitch) > 0.001 ||
      Math.abs(this.goal.distance - this.camera.distance) > 0.02 ||
      Math.abs(this.goal.persp - this.camera.persp) > 0.001;
    this.camera.targetX += (this.goal.targetX - this.camera.targetX) * k;
    this.camera.targetZ += (this.goal.targetZ - this.camera.targetZ) * k;
    this.camera.yaw += (this.goal.yaw - this.camera.yaw) * k;
    this.camera.pitch += (this.goal.pitch - this.camera.pitch) * k;
    this.camera.distance += (this.goal.distance - this.camera.distance) * k;
    this.camera.persp += (this.goal.persp - this.camera.persp) * k;

    const movingMorph = Math.abs(this.morphGoal - this.morph) > 0.002;
    if (movingMorph) {
      this.morph += (this.morphGoal - this.morph) * (this.reducedMotion ? 1 : 1 - Math.exp(-dt * 6.5));
      if (Math.abs(this.morphGoal - this.morph) <= 0.002) this.morph = this.morphGoal;
      this.dirtyPick = true;
    } else if (movingCam) {
      this.dirtyPick = true;
    }

    if (this.dirtyDynamic) this.uploadDynamicBuffers();
    else if (movingMorph && (this.wallCount || this.beaconCount || this.ringCount))
      this.uploadFxInstances(this.morph);

    this.computeViewProj();
    const drawCalls = this.renderScene(time);
    this.renderLabels();

    if (this.hoverQueued && !this.drag) {
      this.hoverQueued = false;
      const hit = this.pickAt(this.lastPointer.x, this.lastPointer.y);
      if (hit.index !== this.lastHover.index || hit.floor !== this.lastHover.floor) {
        this.lastHover = hit;
        this.callbacks.onHover(hit.index, hit.floor);
      }
    }

    this.fpsSamples++;
    if (now - this.fpsTimer >= 600) {
      const fps = Math.round((this.fpsSamples * 1000) / (now - this.fpsTimer));
      this.fpsSamples = 0;
      this.fpsTimer = now;
      this.callbacks.onStats?.({ fps, drawCalls, nodes: this.atlas.nodes.length, arcs: this.arcCount });
    }

    const hasAnimation =
      !this.reducedMotion &&
      ((this.state.layers.shockwave && this.state.blastDepth.size > 0) ||
        (this.state.layers.agents && this.state.beacons.length > 0) ||
        (this.state.layers.traces && this.state.tracePulses.length > 0) ||
        (this.state.layers.boundaries && this.state.boundaryViolations.length > 0) ||
        (this.state.layers.sentinel &&
          (this.state.sentinelArcs.length > 0 || this.state.sentinelWarnings.length > 0)) ||
        this.state.selectedIndex >= 0 ||
        this.state.hoveredIndex >= 0);

    if (movingCam || movingMorph || hasAnimation || this.drag || this.dirtyDynamic) {
      this.raf = requestAnimationFrame(this.frame);
    }
  };

  private renderScene(time: number) {
    if (!this.layout || !this.state || !this.atlas) return 0;
    const gl = this.gl;
    const theme = themes[this.state.scheme];
    const dark = this.state.scheme === 'dark';
    const bg = hexToRgb(theme.paper);
    const ink = hexToRgb(theme.ink);
    const accent = hexToRgb(theme.signal);
    const sunDir: [number, number, number] = [0.58, 0.85, 0.42];
    const detailMix = Math.max(0, Math.min(1, 1 - (this.camera.distance - 18) / (this.layout.extent * 0.85)));
    let draws = 0;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 1. Drafting ground grid
    gl.useProgram(this.groundProg);
    gl.uniformMatrix4fv(this.uGround.uViewProj, false, this.viewProj);
    gl.uniform3fv(this.uGround.uBgColor, bg);
    gl.uniform3fv(this.uGround.uGridColor, hexToRgb(dark ? '#3d4540' : '#c6cbc2'));
    gl.uniform1f(this.uGround.uExtent, this.layout.extent * 1.45);
    gl.uniform1f(this.uGround.uMorph, this.morph);
    gl.bindVertexArray(this.groundVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    draws++;

    // 2. Semantic terrain contour surface
    if (this.morph > 0.02 && this.terrainIndexCount > 0) {
      gl.disable(gl.CULL_FACE);
      gl.useProgram(this.terrainProg);
      gl.uniformMatrix4fv(this.uTerrain.uViewProj, false, this.viewProj);
      gl.uniform1f(this.uTerrain.uMorph, this.morph);
      gl.uniform1f(this.uTerrain.uMaxHeight, this.layout.terrain.maxHeight);
      gl.uniform1f(this.uTerrain.uExtent, this.layout.extent);
      gl.uniform3fv(this.uTerrain.uBgColor, bg);
      gl.uniform3fv(this.uTerrain.uContourLow, hexToRgb(dark ? '#182422' : '#e6ebe5'));
      gl.uniform3fv(this.uTerrain.uContourHigh, hexToRgb(dark ? '#3a6661' : '#8fb2a8'));
      gl.uniform3fv(this.uTerrain.uSunDir, sunDir);
      gl.bindVertexArray(this.terrainVao);
      gl.drawElements(gl.TRIANGLES, this.terrainIndexCount, gl.UNSIGNED_INT, 0);
      gl.enable(gl.CULL_FACE);
      draws++;
    }

    // 3. District plinth pads + 4. File skyscrapers
    const setBuildingUniforms = (
      hover: number,
      select: number,
      districtScale: number,
      selFloor: number,
      isPlinth = 0,
      morph = this.morph,
    ) => {
      gl.useProgram(this.buildingProg);
      gl.uniformMatrix4fv(this.uBuilding.uViewProj, false, this.viewProj);
      gl.uniform1f(this.uBuilding.uMorph, morph);
      gl.uniform1f(this.uBuilding.uTime, time);
      gl.uniform1f(this.uBuilding.uDistrictScale, districtScale);
      gl.uniform2f(this.uBuilding.uHoverSelect, hover, select);
      gl.uniform3fv(this.uBuilding.uBgColor, bg);
      gl.uniform3fv(this.uBuilding.uAccentColor, accent);
      gl.uniform3fv(this.uBuilding.uInkColor, ink);
      gl.uniform3fv(this.uBuilding.uSunDir, sunDir);
      gl.uniform1f(this.uBuilding.uFogStart, this.layout!.extent * 0.78);
      gl.uniform1f(this.uBuilding.uFogEnd, this.layout!.extent * 2.4);
      gl.uniform1f(this.uBuilding.uDark, dark ? 1 : 0);
      gl.uniform1f(this.uBuilding.uSelectedFloor, selFloor);
      gl.uniform1f(this.uBuilding.uDetailMix, detailMix);
      gl.uniform1f(this.uBuilding.uReducedMotion, this.reducedMotion ? 1 : 0);
      gl.uniform1f(this.uBuilding.uIsPlinth, isPlinth);
    };

    if (this.morph < 0.35 && this.districtBuffers.count > 0) {
      setBuildingUniforms(-10, -10, Math.max(0, 1 - this.morph * 3), -1, 1, 0);
      gl.bindVertexArray(this.districtBuffers.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, this.districtBuffers.count);
      draws++;
    }

    if (this.layout.placements.length > 0) {
      const sel = this.state.selectedIndex;
      const symCount = sel >= 0 ? (this.atlas.nodes[sel]?.symbols.length ?? 0) : 0;
      const selFloorNorm =
        symCount > 0 && this.state.selectedFloor >= 0 ? (this.state.selectedFloor + 0.5) / symCount : -1;
      setBuildingUniforms(this.state.hoveredIndex, sel, 1, selFloorNorm, 0, this.morph);
      gl.bindVertexArray(this.buildingVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, this.layout.placements.length);
      draws++;
    }

    // 5. 3D bundled dependency arcs + Sentinel overlay arcs
    if (this.arcCount > 0 || this.sentinelArcCount > 0) {
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.useProgram(this.arcProg);
      gl.uniformMatrix4fv(this.uArc.uViewProj, false, this.viewProj);
      gl.uniform2f(this.uArc.uViewport, this.width, this.height);
      gl.uniform1f(this.uArc.uMorph, this.morph);
      gl.uniform1f(this.uArc.uTime, time);
      gl.uniform1f(this.uArc.uReducedMotion, this.reducedMotion ? 1 : 0);
      if (this.arcCount > 0) {
        gl.bindVertexArray(this.arcVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.ribbonVertexCount, this.arcCount);
        draws++;
      }
      if (this.sentinelArcCount > 0) {
        gl.bindVertexArray(this.sentinelArcVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.ribbonVertexCount, this.sentinelArcCount);
        draws++;
      }
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
    }

    // 6. Translucent advisory plan fences, boundary walls, live agent beacons & pulse rings
    if (this.wallCount || this.beaconCount || this.ringCount) {
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.useProgram(this.fxProg);
      gl.uniformMatrix4fv(this.uFx.uViewProj, false, this.viewProj);
      gl.uniform1f(this.uFx.uTime, time);
      gl.uniform1f(this.uFx.uReducedMotion, this.reducedMotion ? 1 : 0);
      if (this.wallCount) {
        gl.bindVertexArray(this.wallVao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.wallCount);
        draws++;
      }
      if (this.ringCount) {
        gl.bindVertexArray(this.ringVao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.ringCount);
        draws++;
      }
      if (this.beaconCount) {
        gl.depthMask(true);
        gl.bindVertexArray(this.beaconVao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 24, this.beaconCount);
        draws++;
      }
      gl.depthMask(true);
      gl.enable(gl.CULL_FACE);
    }

    gl.bindVertexArray(null);
    return draws;
  }

  private renderLabels() {
    if (!this.layout || !this.state || !this.atlas) return;
    const ctx = this.labelCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    if (this.lassoRect) {
      const { x0, y0, x1, y1 } = this.lassoRect;
      const x = Math.min(x0, x1),
        y = Math.min(y0, y1);
      const w = Math.abs(x1 - x0),
        h = Math.abs(y1 - y0);
      ctx.fillStyle = this.state.scheme === 'dark' ? 'rgba(255,112,70,0.12)' : 'rgba(240,68,22,0.08)';
      ctx.strokeStyle = themes[this.state.scheme].signal;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
    }

    if (!this.state.layers.labels) return;

    const theme = themes[this.state.scheme];
    const dark = this.state.scheme === 'dark';
    const rawM = this.morph;
    const m = rawM * rawM * (3 - 2 * rawM);
    const boxes: { x: number; y: number; w: number; h: number }[] = [];
    const collides = (x: number, y: number, w: number, h: number) => {
      if (x < -4 || y < -4 || x + w > this.width + 4 || y + h > this.height + 4) return true;
      for (const b of boxes) {
        if (x < b.x + b.w + 4 && x + w + 4 > b.x && y < b.y + b.h + 2 && y + h + 2 > b.y) return true;
      }
      return false;
    };

    const drawPill = (
      text: string,
      sx: number,
      sy: number,
      font: string,
      fg: string,
      bg: string,
      border?: string,
      force = false,
    ) => {
      ctx.font = font;
      const tw = ctx.measureText(text).width;
      const pw = tw + 10;
      const ph = 18;
      const bx = sx - pw * 0.5;
      const by = sy - ph * 0.5;
      if (!force && collides(bx, by, pw, ph)) return false;
      boxes.push({ x: bx, y: by, w: pw, h: ph });
      ctx.fillStyle = bg;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, pw, ph, 3);
      else ctx.rect(bx, by, pw, ph);
      ctx.fill();
      if (border) {
        ctx.strokeStyle = border;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, sx, sy + 0.5);
      return true;
    };

    // Priority 1: Live agent badges
    if (this.state.layers.agents) {
      for (const b of this.state.beacons) {
        const idx = this.layout.indexByPath.get(b.path);
        if (idx === undefined) continue;
        const p = this.layout.placements[idx];
        const px = p.cityX * (1 - m) + p.terrainX * m;
        const py = (p.cityBaseY + p.cityH) * (1 - m) + (p.terrainBaseY + p.terrainH) * m + 3.1;
        const pz = p.cityZ * (1 - m) + p.terrainZ * m;
        const pt = projectPoint(this.viewProj, px, py, pz, this.width, this.height);
        if (!pt) continue;
        drawPill(
          b.actor,
          pt.x,
          pt.y,
          '600 11px "Hanken Grotesk Variable", system-ui, sans-serif',
          '#fff',
          b.outcome === 'failed' ? '#c92a2a' : b.color,
          undefined,
          true,
        );
      }
    }

    // Priority 2: Selected / Hovered building + symbol floor callouts when zoomed close
    const focus = [this.state.selectedIndex, this.state.hoveredIndex].filter(
      (i, pos, arr) => i >= 0 && i < this.atlas!.nodes.length && arr.indexOf(i) === pos,
    );
    for (const idx of focus) {
      const p = this.layout.placements[idx];
      const file = this.atlas.nodes[idx];
      const px = p.cityX * (1 - m) + p.terrainX * m;
      const py = (p.cityBaseY + p.cityH) * (1 - m) + (p.terrainBaseY + p.terrainH) * m + 0.8;
      const pz = p.cityZ * (1 - m) + p.terrainZ * m;
      const pt = projectPoint(this.viewProj, px, py, pz, this.width, this.height);
      if (!pt) continue;
      const name = file.path.slice(file.path.lastIndexOf('/') + 1);
      drawPill(
        name,
        pt.x,
        pt.y - 8,
        '600 11.5px "IBM Plex Mono", monospace',
        idx === this.state.selectedIndex ? theme.inverse : theme.ink,
        idx === this.state.selectedIndex ? theme.ink : theme.panel,
        theme.signal,
        true,
      );
      if (
        idx === this.state.selectedIndex &&
        this.camera.distance < this.layout.extent * 0.62 &&
        file.symbols.length
      ) {
        const syms = file.symbols.slice(0, 8);
        for (let f = 0; f < syms.length; f++) {
          const fy =
            p.cityBaseY * (1 - m) +
            p.terrainBaseY * m +
            ((f + 0.5) / file.symbols.length) * (p.cityH * (1 - m) + p.terrainH * m);
          const fpt = projectPoint(this.viewProj, px, fy, pz, this.width, this.height);
          if (!fpt) continue;
          const active = f === this.state.selectedFloor;
          drawPill(
            syms[f].name,
            fpt.x + 56,
            fpt.y,
            `${active ? '600' : '500'} 10px "IBM Plex Mono", monospace`,
            active ? theme.inverse : theme.ink,
            active ? theme.signal : dark ? 'rgba(29,32,31,0.9)' : 'rgba(255,255,255,0.92)',
            active ? theme.signal : theme.outline,
          );
        }
      }
    }

    // Priority 2.5: Sentinel arc destination labels (existing utility match / forgotten twin)
    if (this.state.layers.sentinel && this.state.sentinelArcs.length) {
      const shownTargets = new Set<number>(focus);
      for (const a of this.state.sentinelArcs.slice(0, 8)) {
        const idx = this.layout.indexByPath.get(a.to);
        if (idx === undefined || shownTargets.has(idx)) continue;
        shownTargets.add(idx);
        const p = this.layout.placements[idx];
        const file = this.atlas.nodes[idx];
        const px = p.cityX * (1 - m) + p.terrainX * m;
        const py = (p.cityBaseY + p.cityH) * (1 - m) + (p.terrainBaseY + p.terrainH) * m + 0.95;
        const pz = p.cityZ * (1 - m) + p.terrainZ * m;
        const pt = projectPoint(this.viewProj, px, py, pz, this.width, this.height);
        if (!pt) continue;
        const name = file.path.slice(file.path.lastIndexOf('/') + 1);
        const border =
          a.kind === 'reinvention' ? (dark ? '#d09ffb' : '#9b51e0') : dark ? '#f6bd55' : '#d97706';
        drawPill(
          (a.kind === 'reinvention' ? 'Match · ' : 'Twin · ') + name,
          pt.x,
          pt.y - 8,
          '600 10.5px "IBM Plex Mono", monospace',
          theme.ink,
          theme.panel,
          border,
        );
      }
    }

    // Priority 3: District / Semantic cluster labels
    if (this.camera.distance > this.layout.extent * 0.34) {
      if (m < 0.55) {
        const dList = this.layout.districts
          .filter(
            (d) => d.depth === 1 || (this.camera.distance < this.layout!.extent * 0.85 && d.depth === 2),
          )
          .sort((a, b) => b.fileCount - a.fileCount)
          .slice(0, 18);
        for (const d of dList) {
          const pt = projectPoint(
            this.viewProj,
            d.x,
            d.y + 0.25,
            d.z + d.d * 0.5 - 0.8,
            this.width,
            this.height,
          );
          if (!pt) continue;
          drawPill(
            d.label.toUpperCase(),
            pt.x,
            pt.y,
            '700 9.5px "Hanken Grotesk Variable", system-ui, sans-serif',
            dark ? 'rgba(241,242,236,0.88)' : 'rgba(28,30,28,0.78)',
            dark ? 'rgba(20,22,21,0.86)' : 'rgba(244,245,241,0.9)',
            dark ? 'rgba(96,104,96,0.55)' : 'rgba(138,142,133,0.45)',
          );
        }
      } else {
        for (const c of this.layout.terrain.clusters) {
          const pt = projectPoint(this.viewProj, c.x, c.y, c.z, this.width, this.height);
          if (!pt) continue;
          drawPill(
            c.label.toUpperCase(),
            pt.x,
            pt.y,
            '700 10px "Hanken Grotesk Variable", system-ui, sans-serif',
            dark ? 'rgba(241,242,236,0.86)' : 'rgba(28,30,28,0.78)',
            dark ? 'rgba(20,22,21,0.76)' : 'rgba(244,245,241,0.82)',
          );
        }
      }
    }

    // Priority 4: Pre-ranked skyscraper names (O(1) bounded pass, collision-culled)
    const maxFileLabels = this.camera.distance < this.layout.extent * 0.65 ? 24 : 10;
    let drawn = 0;
    for (const p of this.labelCandidates) {
      if (drawn >= maxFileLabels) break;
      if (p.index === this.state.selectedIndex || p.index === this.state.hoveredIndex) continue;
      const px = p.cityX * (1 - m) + p.terrainX * m;
      const py = (p.cityBaseY + p.cityH) * (1 - m) + (p.terrainBaseY + p.terrainH) * m + 0.65;
      const pz = p.cityZ * (1 - m) + p.terrainZ * m;
      const pt = projectPoint(this.viewProj, px, py, pz, this.width, this.height);
      if (!pt) continue;
      const name = this.atlas.nodes[p.index].path.slice(this.atlas.nodes[p.index].path.lastIndexOf('/') + 1);
      if (
        drawPill(
          name,
          pt.x,
          pt.y,
          '500 10.5px "IBM Plex Mono", monospace',
          dark ? 'rgba(241,242,236,0.9)' : 'rgba(28,30,28,0.88)',
          dark ? 'rgba(29,32,31,0.82)' : 'rgba(255,255,255,0.84)',
        )
      ) {
        drawn++;
      }
    }
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.layout || !this.state || e.button === 2) return;
    this.glCanvas.focus();
    const rect = this.glCanvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const pan = e.button === 1 || e.shiftKey || this.state.cameraMode === '2d';
    const mode = this.lassoActive ? 'lasso' : pan ? 'pan' : 'orbit';
    this.drag = { mode, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, moved: false };
    if (mode === 'lasso') {
      this.lassoRect = { x0: lx, y0: ly, x1: lx, y1: ly };
    }
    this.startLoop();
  };

  private onPointerMove = (e: PointerEvent) => {
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (!this.drag || !this.layout) {
      if (e.target === this.glCanvas) {
        this.hoverQueued = true;
        this.startLoop();
      }
      return;
    }
    const dx = e.clientX - this.drag.x;
    const dy = e.clientY - this.drag.y;
    if (Math.hypot(e.clientX - this.drag.startX, e.clientY - this.drag.startY) > 4) this.drag.moved = true;
    this.drag.x = e.clientX;
    this.drag.y = e.clientY;

    if (this.drag.mode === 'lasso') {
      const rect = this.glCanvas.getBoundingClientRect();
      this.lassoRect = {
        x0: this.drag.startX - rect.left,
        y0: this.drag.startY - rect.top,
        x1: e.clientX - rect.left,
        y1: e.clientY - rect.top,
      };
    } else if (this.drag.mode === 'orbit') {
      this.goal.yaw -= dx * 0.0068;
      this.goal.pitch = Math.max(0.12, Math.min(1.52, this.goal.pitch + dy * 0.0062));
      this.dirtyPick = true;
    } else {
      const scale = (this.camera.distance * 0.92) / Math.max(200, this.height);
      const sy = Math.sin(this.camera.yaw);
      const cy = Math.cos(this.camera.yaw);
      this.goal.targetX += (-dx * cy - dy * sy) * scale;
      this.goal.targetZ += (dx * sy - dy * cy) * scale;
      const clamp = this.layout.extent * 0.95;
      this.goal.targetX = Math.max(-clamp, Math.min(clamp, this.goal.targetX));
      this.goal.targetZ = Math.max(-clamp, Math.min(clamp, this.goal.targetZ));
      this.dirtyPick = true;
    }
    this.startLoop();
  };

  private onPointerCancel = () => {
    if (!this.drag && !this.lassoRect) return;
    this.drag = null;
    this.lassoRect = null;
    this.startLoop();
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;

    if (drag.mode === 'lasso' && this.lassoRect && this.layout) {
      const { x0, y0, x1, y1 } = this.lassoRect;
      const minX = Math.min(x0, x1),
        maxX = Math.max(x0, x1);
      const minY = Math.min(y0, y1),
        maxY = Math.max(y0, y1);
      this.lassoRect = null;
      if (maxX - minX > 8 && maxY - minY > 8) {
        const hits: number[] = [];
        const m = this.morph;
        for (const p of this.layout.placements) {
          const px = p.cityX * (1 - m) + p.terrainX * m;
          const py = (p.cityBaseY + p.cityH * 0.5) * (1 - m) + (p.terrainBaseY + p.terrainH * 0.5) * m;
          const pz = p.cityZ * (1 - m) + p.terrainZ * m;
          const pt = projectPoint(this.viewProj, px, py, pz, this.width, this.height);
          if (pt && pt.x >= minX && pt.x <= maxX && pt.y >= minY && pt.y <= maxY) hits.push(p.index);
        }
        this.callbacks.onLasso(hits);
        this.startLoop();
        return;
      }
    }

    if (!drag.moved) {
      const hit = this.pickAt(e.clientX, e.clientY);
      this.callbacks.onSelect(hit.index, hit.floor);
    }
    this.startLoop();
  };

  private onPointerLeave = () => {
    if (this.lastHover.index !== -1) {
      this.lastHover = { index: -1, floor: -1 };
      this.callbacks.onHover(-1, -1);
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.0012);
    this.zoom(factor);
  };

  dispose() {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.motionMedia.removeEventListener('change', this.onMotionChange);
    this.glCanvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.glCanvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.glCanvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('blur', this.onPointerCancel);
    this.glCanvas.removeEventListener('wheel', this.onWheel);
    this.glCanvas.removeEventListener('pointerleave', this.onPointerLeave);
    const gl = this.gl;
    if (this.pickFb) gl.deleteFramebuffer(this.pickFb);
    if (this.pickTex) gl.deleteTexture(this.pickTex);
    if (this.pickDepth) gl.deleteRenderbuffer(this.pickDepth);
    for (const buf of this.ownedBuffers) gl.deleteBuffer(buf);
    for (const vao of [
      this.buildingVao,
      this.pickVao,
      this.groundVao,
      this.terrainVao,
      this.arcVao,
      this.sentinelArcVao,
      this.wallVao,
      this.beaconVao,
      this.ringVao,
      this.districtBuffers.vao,
    ]) {
      gl.deleteVertexArray(vao);
    }
    gl.deleteProgram(this.buildingProg);
    gl.deleteProgram(this.pickProg);
    gl.deleteProgram(this.groundProg);
    gl.deleteProgram(this.terrainProg);
    gl.deleteProgram(this.arcProg);
    gl.deleteProgram(this.fxProg);
  }
}

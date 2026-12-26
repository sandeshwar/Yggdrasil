/** CPU profiles are data only. Never resolve a script URL or evaluate profile metadata here. */
export const MAX_PROFILE_BYTES = 16 * 1024 * 1024;
const MAX_FRAMES = 100_000;
const MAX_SAMPLES = 500_000;
const MAX_DEPTH = 512;
const MAX_VISITS = 2_000_000;
const MAX_CONTEXTS = 200_000;
const MAX_OUTPUT_FRAMES = 250_000;

export interface ProfileFrame {
  name: string;
  file: string;
  /** One-based source location. Zero means no source line was recorded. */
  line: number;
}
export interface ProfileRow extends ProfileFrame {
  self: number;
  total: number;
  /** Heaviest parent context from root to caller, excluding this frame. */
  stack: ProfileFrame[];
}
export interface Profile {
  format: 'V8' | 'Speedscope';
  name: string;
  unit: 'ms' | 'samples' | 'bytes' | 'none';
  samples: number;
  total: number;
  rows: ProfileRow[];
  flames: { path: ProfileFrame[]; value: number }[];
  warnings: string[];
}

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a profile object.');
  return value as JsonObject;
}
function list(value: unknown, limit: number, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected a list of ' + label + '.');
  if (value.length > limit) throw new Error('Too many ' + label + '. Record a shorter profile.');
  return value;
}
function id(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Invalid profile index or count.');
  return value;
}
function label(value: unknown, fallback = '') {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || value.length > 4096)
    throw new Error('Invalid or oversized profile label.');
  return value.replace(/[\x00-\x1f]/g, ' ');
}
function weight(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error('Expected a finite nonnegative sample weight.');
  return value;
}

interface Stat {
  frame: ProfileFrame;
  total: number;
  self: number;
  visited: number;
  hottest?: Branch;
}
interface Branch {
  stat: Stat;
  parent?: Branch;
  total: number;
  self: number;
  children?: Map<Stat, Branch>;
}

function pathOf(node?: Branch) {
  const frames: ProfileFrame[] = [];
  for (let n = node; n; n = n.parent) frames.push(n.stat.frame);
  return frames.reverse();
}

/** A prefix tree keeps caller contexts distinct while rows merge identical frame locations. */
class Aggregate {
  private stats = new Map<string, Stat>();
  private roots = new Map<Stat, Branch>();
  private leaves: Branch[] = [];
  private contexts = 0;
  private stamp = 0;
  private total = 0;
  readonly warnings: string[] = [];

  frame(name: string, file: string, line: number) {
    const key = JSON.stringify([name, file, line]);
    let stat = this.stats.get(key);
    if (!stat) {
      stat = { frame: { name, file, line }, total: 0, self: 0, visited: 0 };
      this.stats.set(key, stat);
    }
    return stat;
  }

  add(stack: Stat[], value: number) {
    if (!value) return;
    this.total += value;
    if (!Number.isFinite(this.total)) throw new Error('Profile weight exceeds the numeric range.');
    this.stamp++;
    let parent: Branch | undefined;
    for (const stat of stack) {
      const children: Map<Stat, Branch> = parent ? (parent.children ??= new Map()) : this.roots;
      let node: Branch | undefined = children.get(stat);
      if (!node) {
        if (++this.contexts > MAX_CONTEXTS) throw new Error('Too many distinct caller contexts.');
        node = { stat, parent, total: 0, self: 0 };
        children.set(stat, node);
      }
      node.total += value;
      // Recursive frames contribute at most once to the inclusive weight of a row.
      if (stat.visited !== this.stamp) {
        stat.visited = this.stamp;
        stat.total += value;
        if (!stat.hottest || node.total > stat.hottest.total) stat.hottest = node;
      }
      parent = node;
    }
    if (parent) {
      if (!parent.self) this.leaves.push(parent);
      parent.self += value;
      parent.stat.self += value;
    }
  }

  finish(meta: Pick<Profile, 'format' | 'name' | 'unit' | 'samples'>): Profile {
    if (!this.total) throw new Error('Profile contains no positive sample weights.');
    const stats = [...this.stats.values()]
      .filter((item) => item.total > 0)
      .sort((a, b) => b.self - a.self || b.total - a.total);
    const rows: ProfileRow[] = [];
    const flames: Profile['flames'] = [];
    let budget = MAX_OUTPUT_FRAMES;
    for (const { frame, self, total, hottest } of stats) {
      const stack = pathOf(hottest?.parent);
      budget -= stack.length;
      if (rows.length >= 2000 || budget < 0) break;
      rows.push({ ...frame, self, total, stack });
    }
    if (rows.length < stats.length) this.warnings.push('Only the hottest profile rows are shown.');
    budget = MAX_OUTPUT_FRAMES;
    for (const node of this.leaves.sort((a, b) => b.self - a.self)) {
      const path = pathOf(node);
      budget -= path.length;
      if (flames.length >= 4000 || budget < 0) break;
      flames.push({ path, value: node.self });
    }
    if (flames.length < this.leaves.length) this.warnings.push('Only the heaviest call stacks are shown.');
    return { ...meta, total: this.total, rows, flames, warnings: this.warnings };
  }
}

interface CpuNode {
  stat: Stat;
  parent?: CpuNode;
  depth?: number;
  data: JsonObject;
  value: number;
}

function v8(data: JsonObject) {
  const agg = new Aggregate();
  const raw = list(data.nodes, MAX_FRAMES, 'V8 nodes');
  const nodes = new Map<number, CpuNode>();
  for (const value of raw) {
    const node = object(value);
    const key = id(node.id);
    if (nodes.has(key)) throw new Error('Duplicate V8 node identifier.');
    const frame = object(node.callFrame);
    const line = frame.lineNumber;
    const first = line === undefined || line === -1 ? 0 : id(line) + 1;
    if (!Number.isSafeInteger(first)) throw new Error('Invalid V8 line number.');
    const stat = agg.frame(label(frame.functionName, '(anonymous)'), label(frame.url), first);
    nodes.set(key, { stat, data: node, value: 0 });
  }
  function find(key: unknown) {
    const node = nodes.get(id(key));
    if (!node) throw new Error('Unknown V8 node identifier.');
    return node;
  }
  for (const parent of nodes.values()) {
    if (parent.data.children === undefined) continue;
    for (const child of list(parent.data.children, MAX_FRAMES, 'V8 children')) {
      const node = find(child);
      if (node.parent) throw new Error('V8 node has multiple parents.');
      node.parent = parent;
    }
  }
  // Validate all nodes, including unsampled components, in linear time without recursion.
  for (const node of nodes.values()) {
    if (node.depth) continue;
    const chain: CpuNode[] = [];
    let current: CpuNode | undefined = node;
    while (current && current.depth === undefined) {
      current.depth = -1;
      chain.push(current);
      current = current.parent;
    }
    let depth = current?.depth ?? 0;
    if (depth < 0) throw new Error('Cyclic V8 call tree.');
    while (chain.length) {
      if (++depth > MAX_DEPTH) throw new Error('V8 stack exceeds 512 frames.');
      chain.pop()!.depth = depth;
    }
  }

  const samples = data.samples === undefined ? [] : list(data.samples, MAX_SAMPLES, 'V8 samples');
  const deltas =
    data.timeDeltas === undefined ? undefined : list(data.timeDeltas, MAX_SAMPLES, 'V8 time deltas');
  if (deltas && deltas.length !== samples.length)
    throw new Error('V8 samples and time deltas differ in length.');
  let count = samples.length;
  if (count) {
    for (let i = 0; i < count; i++) {
      const node = find(samples[i]);
      node.value += deltas ? weight(deltas[i]) / 1000 : 1;
    }
    if (!deltas) agg.warnings.push('No V8 time deltas. Showing sample counts.');
  } else {
    for (const node of nodes.values()) {
      const hits = id(node.data.hitCount ?? 0);
      count += hits;
      if (count > MAX_SAMPLES) throw new Error('Too many V8 samples.');
      node.value = hits;
    }
    agg.warnings.push('Using V8 hit counts because sampled stacks are absent.');
  }
  let visits = 0;
  for (const node of nodes.values()) {
    if (!node.value) continue;
    visits += node.depth!;
    if (visits > MAX_VISITS) throw new Error('Too many stack entries. Record a shorter profile.');
    const stack: Stat[] = [];
    for (let frame: CpuNode | undefined = node; frame; frame = frame.parent) stack.push(frame.stat);
    agg.add(stack.reverse(), node.value);
  }
  return agg.finish({
    format: 'V8',
    name: label(data.title, 'CPU profile'),
    unit: deltas && samples.length ? 'ms' : 'samples',
    samples: count,
  });
}

function scale(unit: unknown): [Profile['unit'], number] {
  switch (unit) {
    case 'nanoseconds':
      return ['ms', 1e-6];
    case 'microseconds':
      return ['ms', 1e-3];
    case 'milliseconds':
      return ['ms', 1];
    case 'seconds':
      return ['ms', 1000];
    case 'bytes':
      return ['bytes', 1];
    case 'samples':
      return ['samples', 1];
    case 'none':
    case undefined:
      return ['none', 1];
    default:
      throw new Error('Unsupported Speedscope weight unit.');
  }
}

function speedscope(data: JsonObject) {
  const agg = new Aggregate();
  const profiles = list(data.profiles, 256, 'Speedscope profiles').map(object);
  const active = id(data.activeProfileIndex ?? 0);
  const profile =
    profiles[active]?.type === 'sampled'
      ? profiles[active]
      : profiles.find((item) => item.type === 'sampled');
  if (!profile) throw new Error('Choose a sampled Speedscope profile. Evented profiles are unsupported.');
  if (profiles.length > 1) agg.warnings.push('Showing one sampled profile from this recording.');
  const raw = list(object(data.shared).frames, MAX_FRAMES, 'Speedscope frames');
  const frames = raw.map((value) => {
    const frame = object(value);
    return agg.frame(label(frame.name, '(anonymous)'), label(frame.file), id(frame.line ?? 0));
  });
  const samples = list(profile.samples, MAX_SAMPLES, 'Speedscope samples');
  const weights =
    profile.weights === undefined ? undefined : list(profile.weights, MAX_SAMPLES, 'Speedscope weights');
  if (weights && weights.length !== samples.length)
    throw new Error('Speedscope samples and weights differ in length.');
  const [unit, factor] = scale(weights ? profile.unit : 'samples');
  if (!weights) agg.warnings.push('No Speedscope weights. Showing sample counts.');
  let visits = 0;
  for (let i = 0; i < samples.length; i++) {
    const stack = list(samples[i], MAX_DEPTH, 'frames in a Speedscope stack');
    visits += stack.length;
    if (visits > MAX_VISITS) throw new Error('Too many stack entries. Record a shorter profile.');
    const path = stack.map((index) => {
      const frame = frames[id(index)];
      if (!frame) throw new Error('Unknown Speedscope frame identifier.');
      return frame;
    });
    if (!path.length) path.push(agg.frame('(no stack)', '', 0));
    agg.add(path, weights ? weight(weights[i]) * factor : 1);
  }
  return agg.finish({
    format: 'Speedscope',
    name: label(profile.name, 'Sampled profile'),
    unit,
    samples: samples.length,
  });
}

/** Bound JSON structure before allocation, even for short but deeply nested inputs. */
function checkInput(text: string) {
  if (text.length > MAX_PROFILE_BYTES || new TextEncoder().encode(text).length > MAX_PROFILE_BYTES)
    throw new Error('Profile exceeds 16 MiB.');
  let depth = 0,
    containers = 0,
    separators = 0,
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (quoted) {
      if (ch === '\\') i++;
    } else if (ch === '[' || ch === '{') {
      if (++depth > 64 || ++containers > 750_000) throw new Error('Profile JSON structure is too complex.');
    } else if (ch === ']' || ch === '}') depth--;
    else if (ch === ',' && ++separators > 3_000_000) throw new Error('Profile JSON contains too many items.');
  }
}

export function parseProfile(text: string): Profile {
  checkInput(text);
  let data: unknown;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new Error('Invalid profile JSON.');
  }
  const profile = object(data);
  if (Array.isArray(profile.nodes)) return v8(profile);
  if (Array.isArray(profile.profiles)) return speedscope(profile);
  throw new Error('Expected a V8 .cpuprofile or sampled Speedscope JSON file.');
}

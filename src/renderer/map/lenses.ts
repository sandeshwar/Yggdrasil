import { looksLikeTest } from '../../shared/reports';
import { components, type Network } from './layout';
import { isFolder } from './folders';
import { themes, languageColor, type Scheme } from '../theme';

export const lenses = { language: 'Language', coupling: 'Coupling', cycles: 'Cycles', tests: 'Test links' };
export type Lens = keyof typeof lenses;
export type Measure = {
  badge: string;
  description: string;
  color: string;
};
export type Overlay = {
  title: string;
  summary: string;
  description: string;
  legend: { color: string; label: string }[];
  measures: Measure[];
  ranked: number[];
};

function plural(n: number, noun: string) {
  return n + ' ' + noun + (n === 1 ? '' : 's');
}

// All three lenses are scoped to the displayed topology, after grouping and filtering.
// Compute once per graph, lens and palette. No per-frame queries or source reads.
export function measureMap(net: Network, lens: Lens, scheme: Scheme): Overlay | undefined {
  if (lens === 'language') return;
  const { nodes, incoming, outgoing } = net;
  const title = lenses[lens];
  const { caller, neutral, folder } = themes[scheme];
  const alert = languageColor('HTML', scheme);
  const teal = languageColor('Vue', scheme);
  if (lens === 'coupling') {
    const counts = nodes.map((_, i) => {
      const peers = new Set([...incoming[i], ...outgoing[i]]);
      peers.delete(i);
      return peers.size;
    });
    const ranked = counts.map((_, i) => i).sort((a, b) => counts[b] - counts[a]);
    return {
      title,
      summary: 'Peak of ' + plural(counts[ranked[0]] ?? 0, 'neighbor'),
      description:
        'Distinct neighbors in either direction. Mutual links count once. Self links are excluded.',
      legend: [
        { color: neutral, label: '0' },
        { color: caller, label: '1' },
        { color: folder, label: '2–4' },
        { color: alert, label: '5+' },
      ],
      measures: counts.map((n) => ({
        badge: String(n),
        color: n >= 5 ? alert : n >= 2 ? folder : n ? caller : neutral,
        description: plural(n, 'distinct neighbor'),
      })),
      ranked,
    };
  }
  const folders = nodes.some(isFolder);
  if (lens === 'cycles') {
    const { group, count } = components(net);
    const members = Array.from({ length: count }, () => [] as number[]);
    group.forEach((g, i) => members[g].push(i));
    const loops = members
      .filter((items) => items.length > 1 || outgoing[items[0]].has(items[0]))
      .sort((a, b) => b.length - a.length || a[0] - b[0]);
    const measures = nodes.map(() => ({ badge: '–', description: 'No cycle visible', color: neutral }));
    loops.forEach((items, k) => {
      const badge = 'C' + (k + 1);
      for (const i of items)
        measures[i] = {
          badge,
          description:
            'Cycle group ' +
            badge +
            ' · ' +
            (items.length === 1 ? 'self link' : plural(items.length, 'node')),
          color: alert,
        };
    });
    return {
      title,
      summary: plural(loops.length, 'cycle group'),
      description:
        'Matching IDs mark nodes that can all reach each other. Self links form a group of one.' +
        (folders ? ' Folder links can form a cycle even when individual files do not.' : ''),
      legend: [
        { color: alert, label: 'Cycle group' },
        { color: neutral, label: 'No cycle visible' },
      ],
      measures,
      ranked: loops.flat(),
    };
  }
  // Multi-source BFS follows imports from candidate tests. Collapsed folders
  // do not establish a continuous file path, so never traverse them.
  const distance = nodes.map(() => Infinity);
  const queue: number[] = [];
  nodes.forEach((node, i) => {
    if (!isFolder(node) && looksLikeTest(node.path)) {
      distance[i] = 0;
      queue.push(i);
    }
  });
  const seeds = queue.length;
  for (let index = 0; index < queue.length; index++) {
    const i = queue[index];
    for (const j of outgoing[i]) {
      if (isFolder(nodes[j]) || Number.isFinite(distance[j])) continue;
      distance[j] = distance[i] + 1;
      queue.push(j);
    }
  }
  return {
    title,
    summary: plural(seeds, 'likely test') + ' · ' + (queue.length - seeds) + ' linked',
    description:
      'Shortest import distance from a file with a test name. Links do not establish coverage.' +
      (folders ? ' Folders are skipped. Use a file map to trace tests.' : ''),
    legend: [
      { color: teal, label: 'T · likely test' },
      { color: caller, label: 'Hops' },
      { color: neutral, label: 'No path shown' },
    ],
    measures: distance.map((hops, i) =>
      hops === 0
        ? { badge: 'T', description: 'Likely test by name', color: teal }
        : Number.isFinite(hops)
          ? { badge: String(hops), description: plural(hops, 'hop') + ' from a likely test', color: caller }
          : {
              badge: '–',
              description: isFolder(nodes[i]) ? 'Folder skipped' : 'No test path visible',
              color: neutral,
            },
    ),
    ranked: queue,
  };
}

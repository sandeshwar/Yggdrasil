import type { Graph } from '../../shared/platform';

type Node = Graph['nodes'][number];
type FolderNode = Node & { language: 'Folder' };

export function folderOf(path: string) {
  const slash = path.lastIndexOf('/');
  return slash <= 0 ? '.' : path.slice(0, slash);
}

export function isFolder(node: Node): node is FolderNode {
  return node.language === 'Folder';
}

// Keep enough of the parent path to distinguish same-named nodes. For
// packages/{web,api}/src/index.ts the useful part is "web" or "api".
// The full path remains the node ID, keyboard label and hover preview.
export function describeNodes(nodes: Node[]) {
  const groups = new Map<string, number[]>();
  const descriptions = nodes.map((node, i) => {
    const { path } = node;
    const name = path === '.' ? 'Project root' : path.slice(path.lastIndexOf('/') + 1);
    const parent = folderOf(path);
    const count = node.count === undefined ? 'Folder' : node.count + (node.count === 1 ? ' file' : ' files');
    const group = groups.get(name);
    if (group) group.push(i);
    else groups.set(name, [i]);
    return {
      name,
      context: '',
      subtitle: isFolder(node) ? count : parent.slice(parent.lastIndexOf('/') + 1),
    };
  });

  for (const group of groups.values()) {
    if (group.length === 1) continue;
    const parts = group.map((i) => folderOf(nodes[i].path).split('/'));
    const shortest = Math.min(...parts.map((path) => path.length));
    let start = 0,
      end = 0;
    while (start < shortest - 1 && parts.every((path) => path[start] === parts[0][start])) start++;
    while (
      start + end < shortest - 1 &&
      parts.every((path) => path[path.length - end - 1] === parts[0][parts[0].length - end - 1])
    )
      end++;
    group.forEach((i, j) => {
      const context = parts[j].slice(start, parts[j].length - end).join('/');
      descriptions[i].context = context;
      if (!isFolder(nodes[i])) descriptions[i].subtitle = context;
    });
  }
  return descriptions;
}

// Aggregate the current bounded result, not the entire repository. Keep
// complete paths as IDs so packages named "src" in separate trees don't merge.
export function folderGraph(files: Graph) {
  const members = new Map<string, string[]>();
  const paths = new Set<string>();
  for (const node of files.nodes) {
    if (paths.has(node.path)) continue;
    paths.add(node.path);
    const folder = folderOf(node.path);
    const group = members.get(folder);
    if (group) group.push(node.path);
    else members.set(folder, [node.path]);
  }
  const nodes: FolderNode[] = Array.from(members, ([path, group]) => ({
    path,
    language: 'Folder',
    count: group.length,
  }));
  const targets = new Map<string, Map<string, Graph['edges'][number]>>();
  const edges: Graph['edges'] = [];
  for (const link of files.edges) {
    if (!paths.has(link.from) || !paths.has(link.to)) continue;
    const from = folderOf(link.from);
    const to = folderOf(link.to);
    if (from === to) continue;
    const seen = targets.get(from) ?? new Map<string, Graph['edges'][number]>();
    let edge = seen.get(to);
    if (!edge) {
      edge = { from, to, weight: 0 };
      seen.set(to, edge);
      targets.set(from, seen);
      edges.push(edge);
    }
    edge.weight = (edge.weight ?? 0) + (link.weight ?? 1);
  }
  const graph = { nodes, edges, truncated: files.truncated };
  return { graph, members };
}

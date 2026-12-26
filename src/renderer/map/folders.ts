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

export function describeNode(node: Node) {
  const { path } = node;
  const name = path === '.' ? 'Project root' : path.slice(path.lastIndexOf('/') + 1);
  if (!isFolder(node)) return { name, subtitle: folderOf(path) };
  const count = node.count === undefined ? 'Folder' : node.count + (node.count === 1 ? ' file' : ' files');
  const parent = folderOf(path);
  return { name, subtitle: parent === '.' ? count : count + ' · ' + parent };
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

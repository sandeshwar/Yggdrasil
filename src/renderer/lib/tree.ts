export type TreeNode = {
  name: string;
  path: string;
  isFile: boolean;
  children: TreeNode[];
};

export function buildTree(files: string[]): TreeNode {
  const root: TreeNode = { name: 'root', path: '', isFile: false, children: [] };

  for (const file of files) {
    const parts = file.split('/');
    let current = root;
    let currentPath = '';

    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let child = current.children.find((node) => node.name === part);
      if (!child) {
        child = {
          name: part,
          path: currentPath,
          isFile: i === parts.length - 1,
          children: []
        };
        current.children.push(child);
        current.children.sort((a, b) => Number(b.isFile) - Number(a.isFile) || a.name.localeCompare(b.name));
      }
      current = child;
    }
  }

  return root;
}

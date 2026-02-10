import { useMemo, useState } from 'react';
import { buildTree, type TreeNode } from '../lib/tree';

type Props = {
  files: string[];
  selectedId: string | null;
  onSelect: (id: string) => void;
};

function TreeItem({ node, selectedId, onSelect }: { node: TreeNode; selectedId: string | null; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(true);

  if (node.isFile) {
    return (
      <button className={`tree-file ${selectedId === node.path ? 'selected' : ''}`} onClick={() => onSelect(node.path)}>
        {node.name}
      </button>
    );
  }

  return (
    <div>
      {node.path && (
        <button className="tree-dir" onClick={() => setOpen((prev) => !prev)}>
          {open ? '▾' : '▸'} {node.name}
        </button>
      )}
      {open && (
        <div className="tree-children">
          {node.children.map((child) => (
            <TreeItem key={child.path} node={child} selectedId={selectedId} onSelect={onSelect} />
          ))}
        </div>
      )}
    </div>
  );
}

export function FileTree({ files, selectedId, onSelect }: Props) {
  const tree = useMemo(() => buildTree(files), [files]);
  return (
    <div className="file-tree">
      {tree.children.map((child) => (
        <TreeItem key={child.path} node={child} selectedId={selectedId} onSelect={onSelect} />
      ))}
    </div>
  );
}

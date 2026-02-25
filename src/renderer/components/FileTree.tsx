import { useMemo, useState } from 'react';
import { buildTree, type TreeNode } from '../lib/tree';

type Props = {
  files: string[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  sortByDependencies?: boolean;
  dependencyCounts?: Map<string, number>;
};

function TreeItem({
  node,
  selectedId,
  onSelect,
  dependencyCounts
}: {
  node: TreeNode;
  selectedId: string | null;
  onSelect: (id: string) => void;
  dependencyCounts?: Map<string, number>;
}) {
  const [open, setOpen] = useState(true);

  const dependencyCount = dependencyCounts?.get(node.path);

  if (node.isFile) {
    return (
      <button className={`tree-file ${selectedId === node.path ? 'selected' : ''}`} onClick={() => onSelect(node.path)}>
        <span className="tree-file-name">{node.name}</span>
        {dependencyCount !== undefined && dependencyCount > 0 && (
          <span className="tree-dependency-badge" title={`${dependencyCount} connection${dependencyCount > 1 ? 's' : ''}`}>
            {dependencyCount}
          </span>
        )}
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
            <TreeItem
              key={child.path}
              node={child}
              selectedId={selectedId}
              onSelect={onSelect}
              dependencyCounts={dependencyCounts}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// Header/separator section
function SectionHeader({ title }: { title: string }) {
  return (
    <div style={{
      fontSize: 11,
      fontWeight: 600,
      color: '#64748b',
      textTransform: 'uppercase',
      letterSpacing: '0.08em',
      margin: '12px 0 8px 0',
      paddingBottom: 4,
      borderBottom: '1px solid #1e293b',
    }}>
      {title}
    </div>
  );
}

export function FileTree({
  files,
  selectedId,
  onSelect,
  sortByDependencies = false,
  dependencyCounts
}: Props) {
  // In Flow mode: show connected files flat at top, then folders below
  const flowModeData = useMemo(() => {
    if (!sortByDependencies || !dependencyCounts) {
      return null;
    }

    // Get all files with dependencies, sorted by count (highest first)
    const connectedFiles = files
      .map(path => ({ path, count: dependencyCounts.get(path) || 0 }))
      .filter(f => f.count > 0)
      .sort((a, b) => b.count - a.count);

    // Files with no dependencies
    const disconnectedFiles = files.filter(f => (dependencyCounts.get(f) || 0) === 0);

    return { connectedFiles, disconnectedFiles };
  }, [files, sortByDependencies, dependencyCounts]);

  // Regular tree for non-flow mode or disconnected files
  const regularTree = useMemo(() => {
    const filesToTree = flowModeData ? flowModeData.disconnectedFiles : files;
    return buildTree(filesToTree);
  }, [files, flowModeData]);

  return (
    <div className="file-tree">
      {/* Flow mode: Show connected files flat at top */}
      {flowModeData && flowModeData.connectedFiles.length > 0 && (
        <>
          <SectionHeader title="Connected Files" />
          {flowModeData.connectedFiles.map(({ path, count }) => {
            const fileName = path.split('/').pop() || path;
            const isSelected = selectedId === path;
            return (
              <button
                key={path}
                className={`tree-file ${isSelected ? 'selected' : ''}`}
                onClick={() => onSelect(path)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  width: '100%',
                  padding: '6px 8px',
                  marginBottom: 2,
                  borderRadius: 4,
                  background: isSelected ? 'rgba(96, 165, 250, 0.2)' : 'transparent',
                  border: isSelected ? '1px solid #3b82f6' : '1px solid transparent',
                  color: isSelected ? '#60a5fa' : '#cbd5e1',
                  fontSize: 13,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
                onMouseEnter={(e) => {
                  if (!isSelected) {
                    e.currentTarget.style.background = 'rgba(51, 65, 85, 0.5)';
                  }
                }}
                onMouseLeave={(e) => {
                  if (!isSelected) {
                    e.currentTarget.style.background = 'transparent';
                  }
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {fileName}
                </span>
                <span className="tree-dependency-badge" title={`${count} connection${count > 1 ? 's' : ''}`}>
                  {count}
                </span>
              </button>
            );
          })}

          {/* Show regular folders only if there are disconnected files */}
          {flowModeData.disconnectedFiles.length > 0 && (
            <SectionHeader title="All Files" />
          )}
        </>
      )}

      {/* Regular tree structure */}
      {regularTree.children.map((child) => (
        <TreeItem
          key={child.path}
          node={child}
          selectedId={selectedId}
          onSelect={onSelect}
          dependencyCounts={dependencyCounts}
        />
      ))}
    </div>
  );
}

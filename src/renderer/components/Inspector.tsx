import type { GraphNodeType } from '../../shared/types';

export function Inspector({ node }: { node: GraphNodeType | null }) {
  if (!node) {
    return <div className="inspector">Select a file node to inspect details.</div>;
  }

  return (
    <div className="inspector">
      <h3>{node.label}</h3>
      <p><strong>Path:</strong> {node.path}</p>
      <p><strong>Lines:</strong> {node.lines}</p>
      <p><strong>Imports:</strong> {node.imports.length}</p>
      <p><strong>Imported by:</strong> {node.importedBy.length}</p>
      <h4>Code Preview</h4>
      <pre>{node.preview}</pre>
    </div>
  );
}

import { memo } from 'react';
import { BaseEdge, type EdgeProps } from 'reactflow';

interface ExtendEdgeData {
  label?: string;
}

type ExtendEdgeProps = EdgeProps<ExtendEdgeData>;

export const ExtendEdge = memo(({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected
}: ExtendEdgeProps) => {
  const color = '#a855f7';

  // For inheritance, use orthogonal (elbow) routing
  const offsetX = 40;
  const offsetY = 40;

  let path = '';

  // Create orthogonal path
  if (sourcePosition === 'bottom' || targetPosition === 'top') {
    const midY = (sourceY + targetY) / 2;
    path = `M ${sourceX} ${sourceY} L ${sourceX} ${midY} L ${targetX} ${midY} L ${targetX} ${targetY}`;
  } else {
    const midX = (sourceX + targetX) / 2;
    path = `M ${sourceX} ${sourceY} L ${midX} ${sourceY} L ${midX} ${targetY} L ${targetX} ${targetY}`;
  }

  return (
    <>
      {/* Shadow/glow effect */}
      <BaseEdge
        id={`${id}-shadow`}
        path={path}
        style={{
          stroke: color,
          strokeWidth: 6,
          strokeOpacity: selected ? 0.3 : 0.1
        }}
      />

      {/* Main edge */}
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.5 : 2,
          strokeOpacity: selected ? 1 : 0.7
        }}
      />
    </>
  );
});

ExtendEdge.displayName = 'ExtendEdge';

import { memo } from 'react';
import { BaseEdge, getBezierPath, type EdgeProps, Position } from 'reactflow';

interface ImportEdgeData {
  label?: string;
  isTypeOnly?: boolean;
  isDynamic?: boolean;
  highlighted?: boolean;
  dimmed?: boolean;
}

type ImportEdgeProps = EdgeProps<ImportEdgeData>;

export const ImportEdge = memo(({
  id,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  data,
  selected,
  markerEnd
}: ImportEdgeProps) => {
  const isTypeOnly  = data?.isTypeOnly  ?? false;
  const isDynamic   = data?.isDynamic   ?? false;
  const highlighted = data?.highlighted ?? false;
  const dimmed      = data?.dimmed      ?? false;

  // Use ReactFlow's bezier helper so the path terminus is correctly offset
  // from the node border and the arrowhead marker renders flush.
  const [path] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: sourcePosition ?? Position.Bottom,
    targetX,
    targetY,
    targetPosition: targetPosition ?? Position.Top,
    curvature: 0.35,
  });

  // Colour
  let strokeColor: string;
  if (isTypeOnly)             strokeColor = '#06b6d4';
  else if (isDynamic)         strokeColor = '#f59e0b';
  else if (selected)          strokeColor = '#60a5fa';
  else if (highlighted)       strokeColor = '#93c5fd';
  else                        strokeColor = '#64748b';

  // Opacity & width
  let strokeOpacity: number;
  let strokeWidth: number;
  if (selected || highlighted) {
    strokeOpacity = 1;
    strokeWidth   = selected ? 2.5 : 2;
  } else if (dimmed) {
    strokeOpacity = 0.08;
    strokeWidth   = 1;
  } else {
    strokeOpacity = 0.45;
    strokeWidth   = 1.5;
  }

  return (
    <BaseEdge
      id={id}
      path={path}
      markerEnd={markerEnd}
      style={{
        stroke: strokeColor,
        strokeWidth,
        strokeOpacity,
        strokeDasharray: isDynamic ? '5,4' : undefined,
        transition: 'stroke-opacity 0.15s ease, stroke-width 0.15s ease'
      }}
    />
  );
});

ImportEdge.displayName = 'ImportEdge';

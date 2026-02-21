import { memo } from 'react';
import { BaseEdge, type EdgeProps } from 'reactflow';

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
  targetX,
  targetY,
  data,
  selected,
  markerEnd
}: ImportEdgeProps) => {
  const isTypeOnly  = data?.isTypeOnly  ?? false;
  const isDynamic   = data?.isDynamic   ?? false;
  const highlighted = data?.highlighted ?? false;
  const dimmed      = data?.dimmed      ?? false;

  // Cubic bezier — control points curve horizontally so parallel edges separate
  const dx = targetX - sourceX;
  const curvature = 0.35;
  const cx1 = sourceX + dx * curvature;
  const cy1 = sourceY;
  const cx2 = targetX - dx * curvature;
  const cy2 = targetY;
  const path = `M ${sourceX} ${sourceY} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${targetX} ${targetY}`;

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

import { memo } from 'react';
import { BaseEdge, type EdgeProps } from 'reactflow';
import { cn } from '../../lib/utils';

interface ImportEdgeData {
  label?: string;
  isTypeOnly?: boolean;
  isDynamic?: boolean;
}

type ImportEdgeProps = EdgeProps<ImportEdgeData>;

export const ImportEdge = memo(({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected
}: ImportEdgeProps) => {
  const color = '#64748b';
  const isTypeOnly = data?.isTypeOnly ?? false;
  const isDynamic = data?.isDynamic ?? false;

  // Control offset
  const offset = 50;

  // Calculate control points
  let controlX1 = sourceX;
  let controlY1 = sourceY;
  let controlX2 = targetX;
  let controlY2 = targetY;

  // Adjust based on positions
  if (sourcePosition === 'bottom') controlY1 += offset;
  if (sourcePosition === 'top') controlY1 -= offset;
  if (sourcePosition === 'right') controlX1 += offset;
  if (sourcePosition === 'left') controlX1 -= offset;
  if (targetPosition === 'bottom') controlY2 += offset;
  if (targetPosition === 'top') controlY2 -= offset;
  if (targetPosition === 'right') controlX2 += offset;
  if (targetPosition === 'left') controlX2 -= offset;

  // Create smoothstep path (more angular than bezier)
  const midX = (sourceX + targetX) / 2;
  const midY = (sourceY + targetY) / 2;
  const path = `M ${sourceX} ${sourceY} L ${midX} ${sourceY} L ${midX} ${targetY} L ${targetX} ${targetY}`;

  return (
    <BaseEdge
      id={id}
      path={path}
      style={{
        stroke: isTypeOnly ? '#06b6d4' : isDynamic ? '#f59e0b' : color,
        strokeWidth: selected ? 2 : 1.5,
        strokeOpacity: selected ? 1 : 0.5,
        strokeDasharray: isDynamic ? '4,4' : undefined,
        fill: 'none'
      }}
    />
  );
});

ImportEdge.displayName = 'ImportEdge';

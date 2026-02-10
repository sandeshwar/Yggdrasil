import { memo } from 'react';
import { BaseEdge, type EdgeProps } from 'reactflow';

interface RenderEdgeData {
  label?: string;
}

type RenderEdgeProps = EdgeProps<RenderEdgeData>;

export const RenderEdge = memo(({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected
}: RenderEdgeProps) => {
  const color = '#22c55e';

  // Control offset
  const offset = 70;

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

  // Create bezier path
  const path = `M ${sourceX} ${sourceY} C ${controlX1} ${controlY1}, ${controlX2} ${controlY2}, ${targetX} ${targetY}`;

  // Calculate length for animation
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const length = Math.sqrt(dx * dx + dy * dy);
  const dashLength = length / 3;

  return (
    <>
      {/* Base edge */}
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.5 : 2,
          strokeOpacity: 0.2,
          strokeDasharray: '8,4'
        }}
      />

      {/* Animated overlay */}
      <BaseEdge
        id={`${id}-animated`}
        path={path}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.5 : 2,
          strokeDasharray: `${dashLength} ${length}`,
          strokeDashoffset: length,
          animation: 'renderFlow 1.5s ease-in-out infinite',
          pointerEvents: 'none'
        }}
      />

      <style>
        {`
          @keyframes renderFlow {
            0% { stroke-dashoffset: ${length}; }
            50% { stroke-dashoffset: ${length / 2}; }
            100% { stroke-dashoffset: 0; }
          }
        `}
      </style>
    </>
  );
});

RenderEdge.displayName = 'RenderEdge';

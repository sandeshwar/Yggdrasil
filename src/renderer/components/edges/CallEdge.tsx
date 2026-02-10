import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from 'reactflow';
import { cn } from '../../lib/utils';

interface CallEdgeData {
  label?: string;
  callCount?: number;
}

type CallEdgeProps = EdgeProps<CallEdgeData>;

export const CallEdge = memo(({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected
}: CallEdgeProps) => {
  const color = '#2b7cee';

  // Control offset
  const offset = 60;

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
  const dashLength = length / 5;

  return (
    <>
      {/* Base edge */}
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.5 : 2,
          strokeOpacity: 0.3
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
          animation: 'callFlow 2s linear infinite',
          pointerEvents: 'none'
        }}
      />

      {/* Call count label */}
      {data?.callCount && (
        <EdgeLabelRenderer>
          <div
            className="px-1.5 py-0.5 text-xs rounded bg-[#2b7cee20] text-[#60a5fa]"
            style={{
              transform: `translate(-50%, -50%) translate(${(sourceX + targetX) / 2}px, ${(sourceY + targetY) / 2 - 10}px)`
            }}
          >
            {data.callCount}x
          </div>
        </EdgeLabelRenderer>
      )}

      <style>
        {`
          @keyframes callFlow {
            to {
              stroke-dashoffset: 0;
            }
          }
        `}
      </style>
    </>
  );
});

CallEdge.displayName = 'CallEdge';

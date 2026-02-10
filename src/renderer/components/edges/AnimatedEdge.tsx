import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from 'reactflow';
import { cn } from '../../lib/utils';

// ============= ANIMATED EDGE =============
interface AnimatedEdgeData {
  label?: string;
  color?: string;
  speed?: 'slow' | 'normal' | 'fast';
  style?: 'solid' | 'dashed' | 'dotted';
}

type AnimatedEdgeProps = EdgeProps<AnimatedEdgeData>;

export const AnimatedEdge = memo(({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected
}: AnimatedEdgeProps) => {
  const edgeColor = data?.color ?? '#64748b';
  const speed = data?.speed ?? 'normal';
  const style = data?.style ?? 'solid';

  // Calculate control points for bezier curve
  const controlOffset = 50;
  let controlX1 = sourceX;
  let controlY1 = sourceY;
  let controlX2 = targetX;
  let controlY2 = targetY;

  // Adjust control points based on positions
  if (sourcePosition === 'bottom') {
    controlY1 += controlOffset;
  } else if (sourcePosition === 'top') {
    controlY1 -= controlOffset;
  } else if (sourcePosition === 'right') {
    controlX1 += controlOffset;
  } else if (sourcePosition === 'left') {
    controlX1 -= controlOffset;
  }

  if (targetPosition === 'bottom') {
    controlY2 += controlOffset;
  } else if (targetPosition === 'top') {
    controlY2 -= controlOffset;
  } else if (targetPosition === 'right') {
    controlX2 += controlOffset;
  } else if (targetPosition === 'left') {
    controlX2 -= controlOffset;
  }

  // Create bezier path
  const path = `M ${sourceX} ${sourceY} C ${controlX1} ${controlY1}, ${controlX2} ${controlY2}, ${targetX} ${targetY}`;

  // Animation duration based on speed
  const durationMap = {
    slow: '3s',
    normal: '1.5s',
    fast: '0.75s'
  };

  // Get edge length for dash array
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const length = Math.sqrt(dx * dx + dy * dy);
  const dashLength = length / 4;

  return (
    <>
      {/* Main edge */}
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: edgeColor,
          strokeWidth: selected ? 2.5 : 1.5,
          strokeOpacity: selected ? 1 : 0.6,
          strokeDasharray: style === 'dashed' ? '5,5' : style === 'dotted' ? '2,2' : undefined,
          animation: `dash ${durationMap[speed]} linear infinite`,
          filter: selected ? `drop-shadow(0 0 4px ${edgeColor})` : undefined
        }}
      />

      {/* Animated overlay for flow effect */}
      <BaseEdge
        id={`${id}-animated`}
        path={path}
        style={{
          stroke: edgeColor,
          strokeWidth: selected ? 2.5 : 1.5,
          strokeOpacity: 0.8,
          strokeDasharray: `${dashLength} ${length}`,
          strokeDashoffset: length,
          animation: `flow ${durationMap[speed]} linear infinite`,
          pointerEvents: 'none'
        }}
      />

      {/* Label */}
      {data?.label && (
        <EdgeLabelRenderer>
          <div
            className={cn(
              'px-2 py-1 text-xs rounded',
              'bg-[#1e293b] text-[#94a3b8]',
              'border border-[#475569]',
              'whitespace-nowrap',
              'pointer-events-none'
            )}
            style={{
              transform: `translate(-50%, -50%) translate(${(sourceX + targetX) / 2}px, ${(sourceY + targetY) / 2}px)`
            }}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      )}

      {/* Inline keyframes for animation */}
      <style>
        {`
          @keyframes flow {
            to {
              stroke-dashoffset: 0;
            }
          }
          @keyframes dash {
            to {
              stroke-dashoffset: -${length * 2};
            }
          }
        `}
      </style>
    </>
  );
});

AnimatedEdge.displayName = 'AnimatedEdge';

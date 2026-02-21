import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { AlertTriangle } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';
import type { GraphNodeType } from '../../../shared/types';
import { getNodeTypeColor, getNodeSize } from '../../lib/nodeTypeDetector';

// ============= BASE CUSTOM NODE =============
interface BaseCustomNodeData {
  label: string;
  path: string;
  type?: GraphNodeType['type'];
  lines?: number;
  imports?: string[];
  importedBy?: string[];
  isCyclic?: boolean;
}

type BaseCustomNodeProps = NodeProps<BaseCustomNodeData>;

export const BaseCustomNode = memo(({ data, selected }: BaseCustomNodeProps) => {
  const nodeType = data.type ?? 'FILE';
  const color = getNodeTypeColor(nodeType);
  const size = getNodeSize(nodeType);
  const isCyclic = data.isCyclic ?? false;
  const dimmed = (data as any).dimmed ?? false;

  const sizeStyles = {
    small: { width: 140, height: 50 },
    medium: { width: 180, height: 70 },
    large: { width: 220, height: 90 }
  };

  const dimensions = sizeStyles[size];
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, dimensions.width / 8);

  return (
    <div
      className={cn(
        'custom-node',
        'relative transition-all duration-200',
        'border-2 rounded-lg',
        'bg-[#1e293b] text-[#e2e8f0]',
        'hover:shadow-lg hover:scale-105',
        'cursor-pointer',
        selected && 'ring-2 ring-offset-2 ring-offset-[#0f172a] ring-[#0ea5e9]',
        isCyclic && 'border-amber-400/50 shadow-amber-400/30'
      )}
      style={{
        width: dimensions.width,
        height: dimensions.height,
        borderColor: isCyclic ? '#fbbf24' : selected ? color : color,
        backgroundColor: isCyclic ? `${color}15` : `${color}15`,
        boxShadow: isCyclic
          ? `0 0 20px #fbbf2440, inset 0 0 10px #fbbf2420`
          : selected
          ? `0 0 20px ${color}40`
          : undefined,
        opacity: dimmed ? 0.45 : 1,
        transition: 'opacity 0.2s ease, box-shadow 0.2s ease'
      }}
    >
      {/* Input Handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#64748b] !border-2 !border-[#475569]"
      />

      {/* Node Content */}
      <div className="flex flex-col items-center justify-center h-full px-3 py-2">
        {/* Cyclic indicator */}
        {isCyclic && (
          <div className="absolute top-1 right-1">
            <AlertTriangle className="w-3 h-3 text-amber-400" />
          </div>
        )}

        {/* Icon/Type Indicator */}
        <div
          className="w-2 h-2 rounded-full mb-1"
          style={{ backgroundColor: color }}
        />

        {/* Label */}
        <div className="text-sm font-medium text-center truncate w-full" title={data.path}>
          {displayName}
        </div>

        {/* Optional: Lines count */}
        {data.lines !== undefined && size !== 'small' && (
          <div className="text-xs text-[#94a3b8] mt-0.5">
            {data.lines} lines
          </div>
        )}

        {/* Optional: Import counts */}
        {size === 'large' && (
          <div className="flex gap-2 mt-1 text-xs text-[#64748b]">
            {data.imports && data.imports.length > 0 && (
              <span>↓{data.imports.length}</span>
            )}
            {data.importedBy && data.importedBy.length > 0 && (
              <span>↑{data.importedBy.length}</span>
            )}
          </div>
        )}
      </div>

      {/* Output Handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#64748b] !border-2 !border-[#475569]"
      />
    </div>
  );
});

BaseCustomNode.displayName = 'BaseCustomNode';

import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { Box } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';
import type { GraphNodeType } from '../../../shared/types';

interface ComponentNodeData {
  label: string;
  path: string;
  type: 'COMPONENT';
  lines?: number;
  imports?: string[];
  importedBy?: string[];
}

type ComponentNodeProps = NodeProps<ComponentNodeData>;

export const ComponentNode = memo(({ data, selected }: ComponentNodeProps) => {
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, 18);
  const color = '#3b82f6'; // Blue
  const dimmed = (data as any).dimmed ?? false;

  return (
    <div
      className={cn(
        'component-node',
        'relative transition-all duration-300',
        'border-2 rounded-xl',
        'cursor-pointer overflow-hidden',
        'hover:shadow-2xl hover:scale-105 hover:-translate-y-1',
        selected && 'ring-2 ring-offset-2 ring-offset-[#0B1118] ring-[#3b82f6]'
      )}
      style={{
        width: 200,
        height: 80,
        borderColor: selected ? color : color,
        backgroundColor: '#1e293b',
        boxShadow: selected ? `0 0 25px ${color}60, 0 8px 32px ${color}20` : `0 4px 12px #00020`,
        transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
        opacity: dimmed ? 0.45 : 1,
      }}
    >
      {/* Accent bar */}
      <div
        className="absolute left-0 top-0 bottom-0 w-1"
        style={{ backgroundColor: color }}
      />

      {/* Input Handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#3b82f6] !border-2 !border-[#60a5fa] !w-3 !h-3"
        style={{ top: -6 }}
      />

      {/* Content */}
      <div className="flex items-center h-full px-4 gap-3">
        {/* Icon */}
        <div
          className="flex-shrink-0 p-2 rounded-lg"
          style={{ backgroundColor: `${color}20` }}
        >
          <Box size={20} className="text-[#60a5fa]" strokeWidth={2} />
        </div>

        {/* Label */}
        <div className="flex-1 min-w-0">
          <div
            className="text-sm font-semibold text-[#e2e8f0] truncate"
            title={data.path}
          >
            {displayName}
          </div>
          {data.lines !== undefined && (
            <div className="text-xs text-[#64748b] mt-0.5">
              {data.lines} lines
            </div>
          )}
        </div>

        {/* Stats */}
        {(data.imports?.length || data.importedBy?.length) && (
          <div className="flex flex-col gap-1 text-xs text-[#64748b]">
            {data.imports && data.imports.length > 0 && (
              <span className="flex items-center gap-1">
                <span className="text-[#3b82f6]">↓</span>
                {data.imports.length}
              </span>
            )}
            {data.importedBy && data.importedBy.length > 0 && (
              <span className="flex items-center gap-1">
                <span className="text-[#22c55e]">↑</span>
                {data.importedBy.length}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Output Handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#3b82f6] !border-2 !border-[#60a5fa] !w-3 !h-3"
        style={{ bottom: -6 }}
      />
    </div>
  );
});

ComponentNode.displayName = 'ComponentNode';

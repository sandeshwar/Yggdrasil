import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { Braces } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';

interface TypeNodeData {
  label: string;
  path: string;
  type: 'TYPE' | 'ENUM' | 'INTERFACE';
  lines?: number;
  imports?: string[];
  importedBy?: string[];
}

type TypeNodeProps = NodeProps<TypeNodeData>;

export const TypeNode = memo(({ data, selected }: TypeNodeProps) => {
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, 16);
  const color = '#06b6d4'; // Cyan
  const dimmed = (data as any).dimmed ?? false;

  return (
    <div
      className={cn(
        'type-node',
        'relative transition-all duration-300',
        'border-2 rounded-lg',
        'cursor-pointer',
        'hover:shadow-lg hover:scale-105',
        selected && 'ring-2 ring-offset-2 ring-offset-[#0B1118] ring-[#06b6d4]'
      )}
      style={{
        width: 170,
        height: 60,
        borderColor: selected ? color : color,
        backgroundColor: '#1e293b',
        boxShadow: selected ? `0 0 20px ${color}50` : `0 2px 8px #00010`,
        background: `linear-gradient(135deg, ${color}10 0%, #1e293b 50%)`,
        opacity: dimmed ? 0.45 : 1,
        transition: 'opacity 0.2s ease, box-shadow 0.3s ease'
      }}
    >
      {/* Brackets decoration */}
      <div className="absolute left-2 top-1/2 -translate-y-1/2 text-[#06b6d4]/20 text-2xl font-mono">
        {'<>'}
      </div>

      {/* Input Handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#06b6d4] !border-2 !border-[#22d3ee] !w-2.5 !h-2.5"
        style={{ top: -5 }}
      />

      {/* Content */}
      <div className="flex items-center justify-center h-full px-4 gap-2">
        <Braces size={16} className="text-[#22d3ee] flex-shrink-0" strokeWidth={2} />
        <div
          className="text-sm font-medium text-[#e2e8f0] truncate font-mono"
          title={data.path}
        >
          {displayName}
        </div>
      </div>

      {/* Output Handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#06b6d4] !border-2 !border-[#22d3ee] !w-2.5 !h-2.5"
        style={{ bottom: -5 }}
      />
    </div>
  );
});

TypeNode.displayName = 'TypeNode';

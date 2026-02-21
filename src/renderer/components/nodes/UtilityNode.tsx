import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { Wrench } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';

interface UtilityNodeData {
  label: string;
  path: string;
  type: 'UTILITY';
  lines?: number;
  imports?: string[];
  importedBy?: string[];
}

type UtilityNodeProps = NodeProps<UtilityNodeData>;

export const UtilityNode = memo(({ data, selected }: UtilityNodeProps) => {
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, 14);
  const color = '#64748b'; // Slate
  const dimmed = (data as any).dimmed ?? false;

  return (
    <div
      className={cn(
        'utility-node',
        'relative transition-all duration-200',
        'border rounded-md',
        'cursor-pointer',
        'hover:shadow-md hover:scale-[1.02]',
        selected && 'ring-2 ring-offset-1 ring-offset-[#0B1118] ring-[#64748b]'
      )}
      style={{
        width: 140,
        height: 45,
        borderColor: selected ? color : '#475569',
        backgroundColor: '#1e293b',
        borderWidth: 1,
        opacity: dimmed ? 0.45 : 1,
        transition: 'opacity 0.2s ease'
      }}
    >
      {/* Input Handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#64748b] !border !border-[#475569] !w-2 !h-2"
        style={{ top: -4 }}
      />

      {/* Content */}
      <div className="flex items-center justify-center h-full px-2 gap-2">
        <Wrench size={14} className="text-[#64748b] flex-shrink-0" strokeWidth={1.5} />
        <div
          className="text-xs text-[#94a3b8] truncate"
          title={data.path}
        >
          {displayName}
        </div>
      </div>

      {/* Output Handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#64748b] !border !border-[#475569] !w-2 !h-2"
        style={{ bottom: -4 }}
      />
    </div>
  );
});

UtilityNode.displayName = 'UtilityNode';

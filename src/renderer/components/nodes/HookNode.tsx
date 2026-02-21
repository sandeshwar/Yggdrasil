import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { Workflow } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';

interface HookNodeData {
  label: string;
  path: string;
  type: 'HOOK';
  lines?: number;
  imports?: string[];
  importedBy?: string[];
}

type HookNodeProps = NodeProps<HookNodeData>;

export const HookNode = memo(({ data, selected }: HookNodeProps) => {
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, 16);
  const color = '#a855f7'; // Purple
  const dimmed = (data as any).dimmed ?? false;

  return (
    <div
      className={cn(
        'hook-node',
        'relative transition-all duration-300',
        'cursor-pointer',
        'hover:shadow-lg hover:scale-105',
        selected && 'ring-2 ring-offset-2 ring-offset-[#0B1118] ring-[#a855f7]'
      )}
      style={{
        width: 160,
        height: 50,
        borderRadius: 25,
        borderColor: selected ? color : color,
        borderWidth: 2,
        borderStyle: 'solid',
        backgroundColor: '#1e293b',
        boxShadow: selected ? `0 0 20px ${color}50` : `0 2px 8px #00010`,
        opacity: dimmed ? 0.45 : 1,
        transition: 'opacity 0.2s ease, box-shadow 0.3s ease'
      }}
    >
      {/* Input Handle */}
      <Handle
        type="target"
        position={Position.Top}
        className="!bg-[#a855f7] !border-2 !border-[#c084fc] !w-2.5 !h-2.5"
        style={{ top: -5 }}
      />

      {/* Content */}
      <div className="flex items-center justify-center h-full px-3 gap-2">
        <Workflow size={16} className="text-[#c084fc] flex-shrink-0" strokeWidth={2} />
        <div
          className="text-sm font-medium text-[#e2e8f0] truncate"
          title={data.path}
        >
          {displayName}
        </div>
      </div>

      {/* Output Handle */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!bg-[#a855f7] !border-2 !border-[#c084fc] !w-2.5 !h-2.5"
        style={{ bottom: -5 }}
      />
    </div>
  );
});

HookNode.displayName = 'HookNode';

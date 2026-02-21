import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { FlaskConical } from 'lucide-react';
import { cn, getFileName, truncate } from '../../lib/utils';

interface TestNodeData {
  label: string;
  path: string;
  type: 'TEST';
  lines?: number;
  imports?: string[];
  importedBy?: string[];
}

type TestNodeProps = NodeProps<TestNodeData>;

export const TestNode = memo(({ data, selected }: TestNodeProps) => {
  const fileName = getFileName(data.path);
  const displayName = truncate(fileName, 16);
  const color = '#f59e0b'; // Amber
  const dimmed = (data as any).dimmed ?? false;

  return (
    <div
      className={cn(
        'test-node',
        'relative transition-all duration-300',
        'border-2',
        'cursor-pointer',
        'hover:shadow-lg hover:scale-105',
        selected && 'ring-2 ring-offset-2 ring-offset-[#0B1118] ring-[#f59e0b]'
      )}
      style={{
        width: 160,
        height: 60,
        // Diamond shape using transform
        transform: 'rotate(45deg)',
        borderColor: selected ? color : color,
        backgroundColor: '#1e293b',
        boxShadow: selected ? `0 0 15px ${color}40` : `0 2px 8px #00010`,
        borderStyle: 'dashed',
        opacity: dimmed ? 0.45 : 1,
        transition: 'opacity 0.2s ease, box-shadow 0.3s ease'
      }}
    >
      {/* Inner container to counter-rotate content */}
      <div
        className="absolute inset-0 flex items-center justify-center"
        style={{ transform: 'rotate(-45deg)' }}
      >
        {/* Input Handle */}
        <Handle
          type="target"
          position={Position.Top}
          className="!bg-[#f59e0b] !border !border-[#fbbf24] !w-2 !h-2"
          style={{ top: -8, transform: 'rotate(-45deg)' }}
        />

        {/* Content */}
        <div className="flex items-center gap-2">
          <FlaskConical size={16} className="text-[#fbbf24] flex-shrink-0" strokeWidth={2} />
          <div className="text-xs text-[#e2e8f0] truncate max-w-[80px]" title={data.path}>
            {displayName}
          </div>
        </div>

        {/* Output Handle */}
        <Handle
          type="source"
          position={Position.Bottom}
          className="!bg-[#f59e0b] !border !border-[#fbbf24] !w-2 !h-2"
          style={{ bottom: -8, transform: 'rotate(-45deg)' }}
        />
      </div>
    </div>
  );
});

TestNode.displayName = 'TestNode';

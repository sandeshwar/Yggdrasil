export { AnimatedEdge } from './AnimatedEdge';
export { ImportEdge } from './ImportEdge';
export { CallEdge } from './CallEdge';
export { RenderEdge } from './RenderEdge';
export { ExtendEdge } from './ExtendEdge';

// Edge type mapping for React Flow
import { AnimatedEdge } from './AnimatedEdge';
import { ImportEdge } from './ImportEdge';
import { CallEdge } from './CallEdge';
import { RenderEdge } from './RenderEdge';
import { ExtendEdge } from './ExtendEdge';

export const edgeTypes = {
  animated: AnimatedEdge,
  imports: ImportEdge,
  calls: CallEdge,
  render: RenderEdge,
  extends: ExtendEdge
};

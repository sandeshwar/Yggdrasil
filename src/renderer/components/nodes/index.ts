export { BaseCustomNode } from './BaseCustomNode';
export { ComponentNode } from './ComponentNode';
export { HookNode } from './HookNode';
export { PageNode } from './PageNode';
export { UtilityNode } from './UtilityNode';
export { StyleNode } from './StyleNode';
export { TestNode } from './TestNode';
export { TypeNode } from './TypeNode';

// Node type mapping for React Flow
import { BaseCustomNode } from './BaseCustomNode';
import { ComponentNode } from './ComponentNode';
import { HookNode } from './HookNode';
import { PageNode } from './PageNode';
import { UtilityNode } from './UtilityNode';
import { StyleNode } from './StyleNode';
import { TestNode } from './TestNode';
import { TypeNode } from './TypeNode';

export const nodeTypes = {
  base: BaseCustomNode,
  component: ComponentNode,
  hook: HookNode,
  page: PageNode,
  utility: UtilityNode,
  style: StyleNode,
  test: TestNode,
  type: TypeNode
};

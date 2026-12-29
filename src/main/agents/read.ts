import { readEvidence } from '../../shared/evidence/read.js';
import type { WorkspaceIndex } from '../core/index.js';
import { changes } from './changes.js';
import { parseTool, type Access, type AgentRead } from './tools.js';

// This module is loaded only by a separately authorized agent worker.
export function agentRead(root: string, index: WorkspaceIndex, access: Access, input: AgentRead) {
  const { type, ...args } = input;
  const { command } = parseTool('ygg_' + type, args, access);
  if (command.type === 'refresh' || command.type === 'status') throw new Error('INVALID_ARGUMENT');
  const end = performance.now() + 2000;
  const check = () => {
    if (performance.now() > end) throw new Error('BUSY');
  };
  const result =
    command.type === 'changes'
      ? changes(root, index, command, check)
      : readEvidence(index, command, access.source, check);
  check();
  return result;
}

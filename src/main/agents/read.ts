import { readEvidence } from '../../shared/evidence/read.js';
import type { WorkspaceIndex } from '../core/index.js';
import { changes } from './changes.js';
import { cssParity } from './cssParity.js';
import { parseWorkerRead, type Access, type AgentRead } from './tools.js';

// This module is loaded only by a separately authorized agent worker.
export function agentRead(root: string, index: WorkspaceIndex, access: Access, input: AgentRead) {
  const command = parseWorkerRead(input, access);
  const end = performance.now() + 2000;
  const check = () => {
    if (performance.now() > end) throw new Error('BUSY');
  };
  const result =
    command.type === 'changes'
      ? changes(root, index, command, check)
      : command.type === 'css_parity'
        ? cssParity(index, command, check)
        : readEvidence(index, command, access.source, check);
  check();
  return result;
}

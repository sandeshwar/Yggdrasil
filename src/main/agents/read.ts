import { readEvidence } from '../../shared/evidence/read.js';
import type { WorkspaceIndex } from '../core/index.js';
import { changes } from './changes.js';
import { affectedEvidence } from './affected.js';
import { cssParity } from './cssParity.js';
import { sentinelEvidence } from './sentinel.js';
import { parseWorkerRead, type Access, type AgentRead } from './tools.js';

// This module is loaded only by a separately authorized agent worker.
export function agentRead(root: string, index: WorkspaceIndex, access: Access, input: AgentRead) {
  const command = parseWorkerRead(input, access);
  // A mutable Git comparison must verify the entire inventory twice.
  // Leave the queue time to deliver a verified result inside five seconds.
  const end =
    performance.now() +
    (command.type === 'changes' || command.type === 'affected' || command.type === 'sentinel' ? 4500 : 2000);
  const check = () => {
    if (performance.now() > end) throw new Error('BUSY');
  };
  const result =
    command.type === 'changes'
      ? changes(root, index, command, check)
      : command.type === 'affected'
        ? affectedEvidence(root, index, command, check)
        : command.type === 'css_parity'
          ? cssParity(index, command, check)
          : command.type === 'sentinel'
            ? sentinelEvidence(root, index, access, command, check)
            : readEvidence(index, command, access.source, check);
  check();
  return result;
}

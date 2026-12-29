import type { CallToolResult, RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { EvidenceResult } from '../../shared/evidence/read.js';
import { defaultBytes } from '../../shared/evidence/scope.js';
import type { Reply } from './tools.js';

// Include the request ID, escaped text fallback and newline in the wire budget.
export function fit(reply: Reply, maxBytes = defaultBytes, id: RequestId = 0): CallToolResult {
  const items = reply.data.items;
  for (;;) {
    const text = JSON.stringify(reply);
    const result: CallToolResult = { content: [{ type: 'text', text }], structuredContent: reply };
    if (
      Buffer.byteLength(text) <= maxBytes &&
      Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id, result })) + 1 <= 64 * 1024
    )
      return result;
    if (!Array.isArray(items) || items.length < 2) throw new Error('TOO_LARGE');
    items.pop();
    reply.data.returned = items.length;
    if (reply.mode === 'git' && typeof reply.data.offset === 'number')
      reply.data.nextOffset = reply.data.offset + items.length;
    reply.truncated = true;
    if (!reply.reasons.includes('byte_limit')) reply.reasons.push('byte_limit');
  }
}

// CLI responses omit the transport fields, but their evidence must fit the
// same envelope as an MCP response with a UUID snapshot and numeric id.
export function cliEvidence(result: EvidenceResult, maxBytes?: number): EvidenceResult {
  const reply: Reply = { ...result, schemaVersion: 1, mode: 'static', snapshot: '0'.repeat(36) };
  fit(reply, maxBytes);
  const { data, partial, truncated, reasons } = reply;
  return { data, partial, truncated, reasons };
}

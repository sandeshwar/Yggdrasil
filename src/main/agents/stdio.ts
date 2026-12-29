import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { fit } from './budget.js';
import { openAgent } from './service.js';
import { discover, failure, failures, parseTool, type Access } from './tools.js';

export { fit } from './budget.js';

// Split coalesced stdin chunks without buffering an unbounded line.
// The SDK then validates and parses the actual JSON-RPC envelopes.
export async function* frames(input: AsyncIterable<Buffer>, output?: NodeJS.WriteStream) {
  let bytes = 0;
  for await (const chunk of input) {
    for (let offset = 0; offset < chunk.length;) {
      // Allow the SDK to drain a slow pipe before reading another frame.
      if (output?.writableNeedDrain) await once(output, 'drain');
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline + 1;
      bytes += end - offset;
      if (bytes > 16384) throw new Error('TOO_LARGE');
      yield chunk.subarray(offset, end);
      if (newline >= 0) bytes = 0;
      offset = end;
    }
  }
}

export async function serve(root: string, access: Access, version: string) {
  const service = openAgent(root, access);
  const server = new Server({ name: 'yggdrasil', version }, { capabilities: { tools: {} } });
  const tools = discover(access);
  const stream = Readable.from(frames(process.stdin, process.stdout));
  const transport = new StdioServerTransport(stream, process.stdout, { maxBufferSize: 16384 });
  let ready = false;
  server.oninitialized = () => {
    // A notification alone is not a completed protocol handshake.
    ready = server.getClientVersion() !== undefined;
  };
  server.setRequestHandler(ListToolsRequestSchema, () => {
    if (!ready) throw new McpError(ErrorCode.InvalidRequest, 'Initialize the client first.');
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    if (!ready) throw new McpError(ErrorCode.InvalidRequest, 'Initialize the client first.');
    try {
      const { command, expected } = parseTool(params.name, params.arguments ?? {}, access);
      const reply = await service.execute(command, expected, extra.signal);
      const result = fit(reply, command.type === 'context' ? command.maxBytes : undefined, extra.requestId);
      service.recordReply(reply);
      return result;
    } catch (error) {
      const code = failure(error);
      if (code === 'INVALID_ARGUMENT') throw new McpError(ErrorCode.InvalidParams, failures[code]);
      return {
        isError: true,
        structuredContent: {
          schemaVersion: 1,
          mode: 'error',
          code,
          snapshot: '',
          partial: true,
          truncated: false,
          reasons: [code],
          data: {},
        },
        content: [{ type: 'text' as const, text: code + ' ' + failures[code] }],
      };
    }
  });
  let closed = false;
  function shutdown() {
    if (closed) return;
    closed = true;
    stream.destroy();
    process.stdin.destroy();
    void service.close();
  }
  server.onclose = shutdown;
  stream.once('end', shutdown);
  stream.once('error', shutdown);
  process.stdout.once('error', shutdown);
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    await server.connect(transport);
  } catch {
    shutdown();
    throw new Error('UNAVAILABLE');
  }
}

'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

class UserError extends Error {}

const PROTOCOL = '2025-11-25';
const TIMEOUT = 5000;
const MAX_RETIRED = 8;
const MAX_REPLY = 64 * 1024;
const unavailable = () =>
  new UserError('Yggdrasil is unavailable. Check your trusted installation and retry.');
const busy = () => new UserError('The index is busy. Wait a moment and try again.');
const stale = () => new UserError('Evidence changed. Save your files, refresh the index and try again.');

// Git can be used even during discovery to check case handling. Resolve
// inherited search directories before launch and keep the checkout off PATH.
function searchPath(root) {
  const dirs = new Set();
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(entry)) continue;
    try {
      const real = fs.realpathSync.native(entry);
      // An alias can resolve to a name containing the PATH separator.
      if (real.includes(path.delimiter)) continue;
      const relative = path.relative(root, real);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
        dirs.add(real);
    } catch {
      // Ignore missing entries.
    }
  }
  return [...dirs].join(path.delimiter);
}

// One outstanding request per extension instance. Ignore notifications and never
// expose stdout, stderr, error messages or text fallbacks as UI instructions.
function connect(policy, launch = spawn) {
  const args = [policy.script, policy.root];
  if (policy.source) args.push('--source');
  if (policy.git) args.push('--git');
  const child = launch(policy.node, args, {
    shell: false,
    windowsHide: true,
    cwd: policy.installation,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: searchPath(policy.root), SystemRoot: process.env.SystemRoot },
  });

  let buffer = Buffer.alloc(0);
  let sequence = 0;
  let pending;
  const retired = new Set();
  let closed = false;

  function dispose() {
    if (closed) return;
    closed = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(unavailable());
      pending = undefined;
    }
    child.stdin.end();
    if (child.exitCode === null) {
      const timer = setTimeout(() => child.kill(), 500);
      timer.unref();
      child.once('exit', () => clearTimeout(timer));
    }
  }
  child.on('error', dispose);
  child.once('exit', dispose);
  child.stdin.on('error', dispose);
  child.stdout.on('error', dispose);
  child.stdout.once('end', dispose);

  child.stdout.on('data', (chunk) => {
    while (chunk.length && !closed) {
      const end = chunk.indexOf(10);
      const part = end === -1 ? chunk : chunk.subarray(0, end);
      if (buffer.length + part.length > MAX_REPLY) return dispose();
      buffer = Buffer.concat([buffer, part]);
      if (end === -1) return;
      chunk = chunk.subarray(end + 1);
      let message;
      try {
        message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
      } catch {
        return dispose();
      }
      buffer = Buffer.alloc(0);
      if (message?.jsonrpc !== '2.0') return dispose();
      if (message.id === undefined && typeof message.method === 'string') continue;
      if (!('method' in message) && retired.delete(message.id)) continue;
      if (!pending || message.id !== pending.id || 'method' in message) return dispose();
      // The MCP host reports invalid tool parameters as a JSON-RPC error.
      // Reject this call without losing the initialized index or exposing diagnostics.
      if ('error' in message) {
        if (
          pending.method !== 'tools/call' ||
          'result' in message ||
          message.error?.code !== -32602 ||
          typeof message.error.message !== 'string'
        )
          return dispose();
        clearTimeout(pending.timer);
        pending.reject(new UserError('Check the tool arguments and try again.'));
        pending = undefined;
        continue;
      }
      if (!message.result) return dispose();
      clearTimeout(pending.timer);
      pending.resolve(message.result);
      pending = undefined;
    }
  });

  function send(message) {
    const frame = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n';
    if (closed || Buffer.byteLength(frame) > 16 * 1024) throw unavailable();
    child.stdin.write(frame);
  }

  function request(method, params) {
    if (pending || closed) throw unavailable();
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A data request can time out just before the host replies BUSY.
        // Status and refresh bypass the queue and must still be responsive.
        if (method === 'initialize' || params.name === 'ygg_status' || params.name === 'ygg_refresh')
          return dispose();
        pending = undefined;
        // Cancellation may suppress the reply entirely. Keep only recent IDs.
        if (retired.size >= MAX_RETIRED) retired.delete(retired.values().next().value);
        retired.add(id);
        try {
          send({ method: 'notifications/cancelled', params: { requestId: id } });
          reject(busy());
        } catch {
          dispose();
          reject(unavailable());
        }
      }, TIMEOUT);
      pending = { id, method, resolve, reject, timer };
      try {
        send({ id, method, params });
      } catch {
        dispose();
      }
    });
  }

  async function initialize() {
    const result = await request('initialize', {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'yggdrasil-vscode', version: '0.1.0' },
    });
    if (
      result.serverInfo?.name !== 'yggdrasil' ||
      result.protocolVersion !== PROTOCOL ||
      !result.capabilities?.tools
    ) {
      dispose();
      throw unavailable();
    }
    send({ method: 'notifications/initialized' });
  }

  async function call(name, args = {}) {
    const result = await request('tools/call', { name, arguments: args });
    const value = result.structuredContent;
    if (result.isError) {
      if (value?.code === 'STALE_SNAPSHOT') throw stale();
      if (value?.code === 'OUT_OF_SCOPE')
        throw new UserError('Check that the saved file is indexed and the required access is enabled.');
      if (value?.code === 'BUSY' || value?.code === 'NOT_READY') throw busy();
      throw new UserError('The tool could not complete. Check scope, save changes and refresh the index.');
    }
    if (
      value?.schemaVersion !== 1 ||
      !value.data ||
      typeof value.partial !== 'boolean' ||
      typeof value.truncated !== 'boolean' ||
      !Array.isArray(value.reasons) ||
      typeof value.mode !== 'string'
    )
      throw unavailable();
    const status = name === 'ygg_status' || name === 'ygg_refresh';
    if (value.mode !== (status ? 'status' : name === 'ygg_changes' ? 'git' : 'static')) throw unavailable();
    if (status ? typeof value.data.ready !== 'boolean' : !Array.isArray(value.data.items))
      throw unavailable();
    if ((!status || value.data.ready) && (typeof value.snapshot !== 'string' || !value.snapshot.length))
      throw unavailable();
    if (args.expectedSnapshot !== undefined && value.snapshot !== args.expectedSnapshot) throw stale();
    if ((name === 'ygg_context' || name === 'ygg_tests') && args.path && value.data.path !== args.path)
      throw stale();
    if (name === 'ygg_search' && value.data.mode !== args.mode) throw stale();
    return value;
  }

  return {
    initialize,
    call,
    dispose,
    get closed() {
      return closed;
    },
  };
}

module.exports = { connect, stale, UserError };

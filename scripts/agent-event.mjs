// Pipe one event per line. Keep the credential out of shell arguments and logs.

import { request } from 'node:http';
const endpoint = process.env.YGGDRASIL_FEED;
const token = process.env.YGGDRASIL_TOKEN;
const port = Number(/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/v1\/events$/.exec(endpoint ?? '')?.[1]);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token || ''))
  throw new Error('Set YGGDRASIL_FEED and YGGDRASIL_TOKEN using the Live agents panel.');
async function* messages() {
  let pending = Buffer.alloc(0);
  const decoder = new TextDecoder('utf8', { fatal: true });
  for await (const chunk of process.stdin) {
    const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let start = 0,
      end;
    while ((end = data.indexOf(10, start)) >= 0) {
      if (end - start > 8192) throw new Error('Event exceeds 8 KiB.');
      yield decoder.decode(data.subarray(start, end));
      start = end + 1;
    }
    if (data.length - start > 8192) throw new Error('Event exceeds 8 KiB.');
    pending = data.subarray(start);
  }
  if (pending.length) yield decoder.decode(pending);
}
for await (const line of messages()) {
  if (!line.trim()) continue;
  const size = Buffer.byteLength(line);
  if (size > 8192) throw new Error('Event exceeds 8 KiB.');
  // A fresh direct connection avoids global HTTP proxy agents. Never redirect.
  await new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        agent: false,
        method: 'POST',
        path: '/v1/events',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': size,
          Authorization: 'Bearer ' + token,
        },
        signal: AbortSignal.timeout(6000),
      },
      (response) => {
        response.resume();
        if (response.statusCode === 204) resolve();
        else reject(new Error('Feed rejected the event (HTTP ' + response.statusCode + ').'));
      },
    );
    req.on('error', () => reject(new Error('Could not reach the local feed.')));
    req.end(line);
  });
}

// Read one JSON request from stdin. Only the desktop can issue grants.
import { request } from 'node:http';

async function coordinate() {
  const port = Number(
    /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/v1\/events$/.exec(process.env.YGGDRASIL_FEED ?? '')?.[1],
  );
  const token = process.env.YGGDRASIL_TOKEN;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token ?? ''))
    throw new Error('Set YGGDRASIL_FEED and YGGDRASIL_TOKEN using the Live agents panel.');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8192) throw new Error('Request exceeds 8 KiB.');
    chunks.push(chunk);
  }
  if (!size) throw new Error('Pipe one coordination request as JSON.');
  // Never proxy or follow redirects. Do not echo diagnostic response bodies.
  const response = await new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        agent: false,
        method: 'POST',
        path: '/v1/coordinate',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': size,
          Authorization: 'Bearer ' + token,
        },
        signal: AbortSignal.timeout(6000),
      },
      resolve,
    );
    req.on('error', () => reject(new Error('Could not reach the local feed.')));
    req.end(Buffer.concat(chunks));
  });
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error('Coordination request refused (HTTP ' + response.statusCode + ').');
  }
  try {
    const parts = [];
    let received = 0;
    for await (const part of response) {
      received += part.length;
      if (received > 512 * 1024) throw new Error();
      parts.push(part);
    }
    const result = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(parts)));
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch {
    throw new Error('Invalid or incomplete feed response.');
  }
}
coordinate().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

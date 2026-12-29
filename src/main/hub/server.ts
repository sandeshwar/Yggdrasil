import { createServer, type ServerResponse } from 'node:http';
import { accessPolicy, Failure } from './access.js';
import { HubStore } from './store.js';

// A single writer binds to loopback only. Terminate external TLS in a managed
// proxy with a request quota, and retain the Authorization header, never its log.
export function hubServer(file: string, readPolicy: () => string) {
  let source = readPolicy(),
    policy = accessPolicy(source);
  const store = new HubStore(file);
  policy = accessPolicy(source, store.directory.list());
  function refreshPolicy() {
    const next = readPolicy();
    if (next !== source) {
      policy = accessPolicy(next, store.directory.list());
      source = next;
    }
  }
  const sweep = setInterval(() => {
    try {
      refreshPolicy();
      store.cleanup(policy.retentionDays);
    } catch {
      console.error('Team storage maintenance failed.');
    }
  }, 5000);
  sweep.unref();
  function reply(res: ServerResponse, status: number, value: unknown, scim = false) {
    res.writeHead(status, {
      'Content-Type': scim ? 'application/scim+json' : 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(
      status === 204
        ? undefined
        : JSON.stringify(
            scim && status >= 400
              ? { schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status) }
              : value,
          ),
    );
  }
  let pending = 0;
  const server = createServer(
    { requestTimeout: 20000, headersTimeout: 10000, keepAliveTimeout: 5000, maxHeaderSize: 16384 },
    async (req, res) => {
      const scim = req.url?.startsWith('/scim/v2/Users') ?? false;
      if (req.headers.origin) return reply(res, 400, {});
      if (scim) {
        if (
          !['GET', 'DELETE'].includes(req.method ?? '') &&
          !/^application\/(?:scim\+)?json(?:;|$)/i.test(req.headers['content-type'] ?? '')
        )
          return reply(res, 415, {}, true);
      } else if (
        req.method !== 'POST' ||
        req.url !== '/v1' ||
        req.headers['content-type'] !== 'application/json'
      )
        return reply(res, 400, {});
      if (pending >= 32) return reply(res, 429, {});
      pending++;
      try {
        const match = /^Bearer ([a-zA-Z0-9_.~-]{32,8192})$/.exec(req.headers.authorization ?? '');
        if (!match) throw new Failure(401);
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 1048576) throw new Failure(413);
          chunks.push(chunk);
        }
        refreshPolicy();
        if (scim) {
          if (!policy.canProvision(match[1])) throw new Failure(401);
          let data;
          if (bytes)
            try {
              data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
              throw new Failure(400);
            }
          const result = store.directory.request(req.url!, req.method!, data, (users) => {
            try {
              accessPolicy(source, users);
            } catch {
              throw new Failure(409);
            }
          });
          if (req.method !== 'GET') policy = accessPolicy(source, store.directory.list());
          return reply(res, result.status, result.body, true);
        }
        const used = policy;
        const actor = await used.authenticate(match[1]);
        if (used !== policy) throw new Failure(403);
        let input;
        try {
          input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          throw new Failure(400);
        }
        reply(res, 200, store.run(actor, input));
      } catch (e) {
        reply(res, e instanceof Failure ? e.status : 503, {}, scim);
      } finally {
        pending--;
      }
    },
  );
  server.maxConnections = 64;
  server.setTimeout(20000, (socket) => socket.destroy());
  server.once('close', () => {
    clearInterval(sweep);
    store.close();
  });
  store.cleanup(policy.retentionDays);
  return server;
}

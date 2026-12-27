import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { storePrivate } from '../protection.js';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'));
const validClient = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(id) && id !== 'dynamic_agent_client';
const permission = 'chatgpt.tokens.use.direct';
const random = () => randomBytes(32).toString('base64url');
const digest = (input: string) => createHash('sha256').update(input).digest('base64url');
type Registration = { id: string; subject: string };
type Registry = { host: string; accounts: Registration[] };
export type ChatGPTCredentials = {
  client: string;
  account: string;
  access: string;
  refresh?: string;
  expires: number;
};
type Session = ChatGPTCredentials & {
  key: string;
  refreshing?: Promise<void>;
};

// The public registration file stays separate from the encrypted model connection.
function registry(dir: string): Registry {
  const file = join(dir, 'chatgpt-clients.json');
  if (!existsSync(file)) {
    const value = { host: 'urn:uuid:' + randomUUID(), accounts: [] };
    storePrivate(file, JSON.stringify(value));
    return value;
  }
  const saved: Registry = JSON.parse(readFileSync(file, 'utf8'));
  if (
    !/^urn:uuid:[a-f0-9-]{36}$/.test(saved.host) ||
    !Array.isArray(saved.accounts) ||
    saved.accounts.some((a) => !validClient(a.id) || typeof a.subject !== 'string')
  )
    throw new Error('Invalid ChatGPT registration.');
  return saved;
}

async function authorize(
  host: string,
  client: string | undefined,
  open: (url: string) => Promise<void>,
  signal: AbortSignal,
) {
  const state = random(),
    nonce = random(),
    verifier = random();
  const server = createServer();
  try {
    return await new Promise<{
      code: string;
      client: string;
      redirect: string;
      verifier: string;
      nonce: string;
    }>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error()), { once: true });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string' || signal.aborted) return reject(new Error());
        const redirect = 'http://127.0.0.1:' + address.port + '/auth/callback';
        server.on('request', (req, res) => {
          res.setHeader('content-type', 'text/plain; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.setHeader('referrer-policy', 'no-referrer');
          const query = new URLSearchParams(req.url?.split('?')[1]);
          if (
            req.method !== 'GET' ||
            req.headers.host !== '127.0.0.1:' + address.port ||
            !req.url?.startsWith('/auth/callback?') ||
            query.get('state') !== state
          ) {
            res.writeHead(400).end('Invalid callback.');
            return;
          }
          const issued = query.get('client_id') ?? client;
          const code = query.get('code');
          if (query.has('error') || !code || !validClient(issued) || (client && issued !== client)) {
            res.writeHead(400).end('Authorization declined. Return to Yggdrasil.');
            return reject(new Error());
          }
          res.end('Return to Yggdrasil to finish signing in. You can close this tab.');
          resolve({ code, client: issued, redirect, verifier, nonce });
        });
        const query = new URLSearchParams({
          client_id: client ?? 'dynamic_agent_client',
          ...(client ? {} : { agent_name_hint: 'Yggdrasil' }),
          ext_agent_host_id: host,
          response_type: 'code',
          redirect_uri: redirect,
          scope: 'openid profile email offline_access resource.invoke ' + permission,
          resource,
          state,
          nonce,
          code_challenge_method: 'S256',
          code_challenge: digest(verifier),
        });
        open(issuer + '/api/accounts/authorize?' + query).catch(reject);
      });
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function exchange(client: string, fields: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(issuer + '/api/accounts/oauth/token', {
    method: 'POST',
    redirect: 'error',
    signal,
    body: new URLSearchParams({ client_id: client, resource, ...fields }),
  });
  if (!response.ok) throw new Error();
  const data = await response.json();
  if (
    typeof data.access_token !== 'string' ||
    !data.access_token ||
    !Number.isFinite(data.expires_in) ||
    data.expires_in <= 0 ||
    (data.scope !== undefined && !data.scope.split(' ').includes(permission))
  )
    throw new Error();
  return {
    access: data.access_token as string,
    expires: Date.now() + data.expires_in * 1000,
    refresh: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
    identity: data.id_token,
    scope: data.scope,
  };
}

class ChatGPT {
  private pending?: AbortController;
  private session?: Session;
  onRefresh?: (handle: string) => void;
  credentials(handle: string): ChatGPTCredentials {
    if (!this.session || this.session.key !== handle) throw new Error('Sign in with ChatGPT again.');
    const { client, account, access, refresh, expires } = this.session;
    return { client, account, access, refresh, expires };
  }
  restore(credentials: ChatGPTCredentials) {
    const { client, account, access, refresh, expires } = credentials;
    if (
      !validClient(client) ||
      typeof account !== 'string' ||
      typeof access !== 'string' ||
      !access ||
      (refresh !== undefined && typeof refresh !== 'string') ||
      !Number.isFinite(expires)
    )
      throw new Error('Invalid ChatGPT session.');
    const key = randomUUID();
    this.session = { key, client, account, access, refresh, expires };
    return { key, account };
  }
  cancelLogin() {
    this.pending?.abort();
    this.pending = undefined;
  }
  accounts(dir: string) {
    return registry(dir).accounts.map(({ id }, i) => ({
      id,
      name: 'Account ' + (i + 1) + ' · ' + id.slice(-6),
    }));
  }
  async login(dir: string, open: (url: string) => Promise<void>, client?: string) {
    const saved = registry(dir);
    const previous = saved.accounts.find((a) => a.id === client);
    if (client !== undefined && !previous) throw new Error('Choose a registered ChatGPT account.');
    this.pending?.abort();
    const controller = (this.pending = new AbortController());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
    try {
      const callback = await authorize(saved.host, client, open, signal);
      const data = await exchange(
        callback.client,
        {
          grant_type: 'authorization_code',
          code: callback.code,
          code_verifier: callback.verifier,
          redirect_uri: callback.redirect,
        },
        signal,
      );
      if (!data.scope) throw new Error();
      const { payload } = await jwtVerify(data.identity, keys, {
        issuer,
        audience: callback.client,
        requiredClaims: ['exp', 'sub', 'nonce'],
      });
      signal.throwIfAborted();
      if (!payload.sub || payload.nonce !== callback.nonce) throw new Error();
      const subject = digest(saved.host + ':' + payload.sub);
      const existing = saved.accounts.find((a) => a.id === callback.client);
      if (existing && existing.subject !== subject) throw new Error();
      if (!existing) {
        saved.accounts.push({ id: callback.client, subject });
        storePrivate(join(dir, 'chatgpt-clients.json'), JSON.stringify(saved));
      }
      this.pending = undefined;
      this.disconnect();
      return this.restore({
        account: typeof payload.email === 'string' ? payload.email : 'ChatGPT · ' + callback.client.slice(-6),
        client: callback.client,
        access: data.access,
        expires: data.expires,
        refresh: data.refresh,
      });
    } catch {
      throw new Error(
        signal.aborted
          ? 'ChatGPT sign-in cancelled or timed out.'
          : 'ChatGPT sign-in failed. Check the selected account and allow ChatGPT plan usage.',
      );
    } finally {
      if (this.pending === controller) this.pending = undefined;
    }
  }
  async token(key: string) {
    const session = this.session;
    if (!session || key !== session.key) throw new Error('Sign in with ChatGPT again.');
    if (session.expires <= Date.now() + 30000) {
      if (!session.refresh) throw new Error('Sign in with ChatGPT again.');
      session.refreshing ??= exchange(
        session.client,
        { grant_type: 'refresh_token', refresh_token: session.refresh },
        AbortSignal.timeout(10000),
      )
        .then((data) => {
          session.access = data.access;
          session.refresh = data.refresh ?? session.refresh;
          session.expires = data.expires;
          if (session === this.session) this.onRefresh?.(session.key);
        })
        .catch(() => {
          throw new Error('Sign in with ChatGPT again.');
        })
        .finally(() => {
          session.refreshing = undefined;
        });
      await session.refreshing;
    }
    if (session !== this.session) throw new Error('ChatGPT disconnected.');
    return session.access;
  }
  async disconnect() {
    this.cancelLogin();
    const session = this.session;
    this.session = undefined;
    return session?.refresh ? this.revoke(session) : true;
  }
  private async revoke(session: Session) {
    await session.refreshing?.catch(() => {});
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(issuer + '/api/accounts/oauth/revoke', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
          body: new URLSearchParams({
            token: session.refresh!,
            token_type_hint: 'refresh_token',
            client_id: session.client,
          }),
        });
        if (response.ok) return true;
      } catch {
        /* Best effort when closing a workspace offline. */
      }
      if (!attempt) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return false;
  }
}

export const chatGPT = new ChatGPT();

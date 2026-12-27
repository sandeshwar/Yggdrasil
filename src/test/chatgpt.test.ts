// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { chatGPT } from '../main/assistant/chatgpt.js';

const dirs: string[] = [];
afterEach(() => {
  chatGPT.disconnect();
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('checks the loopback callback, account identity and grant, keeps tokens in main and reuses the registration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auri-auth-'));
  dirs.push(dir);
  const localFetch = globalThis.fetch;
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  const client = 'oaiapp_sample';
  let attempt: URLSearchParams,
    subject = 'user-id',
    registered = false,
    refreshes = 0;
  const checks: string[] = [];
  async function open(url: string) {
    const destination = new URL(url);
    attempt = destination.searchParams;
    checks.push(destination.origin + destination.pathname, attempt.get('client_id')!);
    const callback = new URL(attempt.get('redirect_uri')!);
    callback.searchParams.set('code', 'returned');
    if (!registered) callback.searchParams.set('client_id', client);
    const invalid = await localFetch(callback);
    checks.push(String(invalid.status));
    callback.searchParams.set('state', attempt.get('state')!);
    await localFetch(callback);
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url) === 'https://auth.openai.com/.well-known/jwks.json')
        return Response.json({ keys: [jwk] });
      if (String(url) === 'https://auth.openai.com/api/accounts/oauth/revoke') return new Response('');
      if (String(url) !== 'https://auth.openai.com/api/accounts/oauth/token')
        throw new Error('Unexpected URL');
      const form = init?.body as URLSearchParams;
      if (form.get('grant_type') === 'refresh_token') {
        refreshes++;
        return Response.json({ access_token: 'updated-access', expires_in: 3600 });
      }
      const challenge = createHash('sha256').update(form.get('code_verifier')!).digest('base64url');
      if (
        challenge !== attempt.get('code_challenge') ||
        form.get('client_id') !== client ||
        form.get('redirect_uri') !== attempt.get('redirect_uri') ||
        form.get('code') !== 'returned'
      )
        throw new Error();
      const id_token = await new SignJWT({ nonce: attempt.get('nonce'), email: 'test@example.invalid' })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer('https://auth.openai.com')
        .setAudience(client)
        .setSubject(subject)
        .setExpirationTime('1h')
        .sign(privateKey);
      return Response.json({
        id_token,
        access_token: 'access-secret',
        refresh_token: 'refresh-secret',
        scope: 'chatgpt.tokens.use.direct',
        expires_in: 10,
      });
    }),
  );
  const session = await chatGPT.login(dir, open);
  registered = true;
  expect(session.account).toBe('test@example.invalid');
  expect(checks).toEqual(['https://auth.openai.com/api/accounts/authorize', 'dynamic_agent_client', '400']);
  const disk = readFileSync(join(dir, 'chatgpt-clients.json'), 'utf8');
  expect(disk).not.toMatch(/access-secret|refresh-secret|test@example|user-id/);
  expect(chatGPT.accounts(dir)[0].id).toBe(client);
  await expect(chatGPT.token('wrong session')).rejects.toThrow();
  expect(await Promise.all([chatGPT.token(session.key), chatGPT.token(session.key)])).toEqual([
    'updated-access',
    'updated-access',
  ]);
  expect(refreshes).toBe(1);
  subject = 'other-user';
  await expect(chatGPT.login(dir, open, client)).rejects.toThrow(/sign-in failed/);
  expect(checks[4]).toBe(client);
  expect(await chatGPT.token(session.key)).toBe('updated-access');
  expect(await chatGPT.disconnect()).toBe(true);
  await expect(chatGPT.token(session.key)).rejects.toThrow();
});

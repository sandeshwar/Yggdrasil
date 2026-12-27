// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuriSettings } from '../main/assistant/settings.js';
import { chatGPT } from '../main/assistant/chatgpt.js';
import { resetProviderSession } from '../main/assistant/transport.js';
import { configured, initialConnection, providers, resolvedConnection } from '../shared/model.js';

let dir: string, file: string;
const secret = randomBytes(32);
const settings = {
  provider: 'responses' as const,
  endpoint: 'https://example.org/prefix/v1',
  model: 'test-model',
  key: 'example-secret',
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'auri-settings-'));
  file = join(dir, 'auri-connection.json');
});
afterEach(async () => {
  chatGPT.onRefresh = undefined;
  await chatGPT.disconnect();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('restores encrypted preferences with a new credential handle and binds it to the selected provider and URL', async () => {
  const app = new AuriSettings(dir, secret);
  const pending = app.save(settings);
  const previous = app.load().connection;
  app.beforeQuit();
  expect(await pending).toBe('');
  const bytes = readFileSync(file, 'utf8');
  expect(bytes).not.toMatch(/test-model|example-secret|example.org/);
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
  const next = new AuriSettings(dir, secret);
  const { connection } = next.load();
  expect(connection).toMatchObject({ ...settings, key: '', savedKey: expect.any(String) });
  expect(connection.savedKey).not.toBe(previous.savedKey);
  expect(configured(connection)).toBe(true);
  expect(next.authorize(resolvedConnection(connection)).key).toBe(settings.key);
  for (const patch of [
    { provider: 'chat' as const },
    { endpoint: 'https://elsewhere.test/v1' },
    { endpoint: settings.endpoint + '/proxy' },
    previous,
  ])
    expect(() => next.authorize({ ...connection, ...patch })).toThrow(/different connection/);
  const updated = next.save({ ...connection, model: 'other' });
  next.beforeQuit();
  await updated;
  const restart = new AuriSettings(dir, secret);
  expect(restart.authorize(restart.load().connection)).toMatchObject({ ...settings, model: 'other' });
});

it('cancels pending saves on clear and never restores removed credentials', async () => {
  const app = new AuriSettings(dir, secret);
  const first = app.save(settings);
  app.beforeQuit();
  await first;
  const original = app.load().connection;
  const pending = app.save({ ...original, model: 'new-model' });
  await app.save(null);
  await pending;
  app.beforeQuit();
  expect(existsSync(file)).toBe(false);
  expect(() => app.authorize(original)).toThrow();
  expect(new AuriSettings(dir, secret).load().connection).toEqual(initialConnection);
});

it('keeps an API key in memory only without an OS vault and still remembers keyless model settings', async () => {
  const app = new AuriSettings(dir, undefined);
  const pending = app.save(settings);
  app.beforeQuit();
  expect(await pending).toMatch(/credential store/);
  expect(app.authorize(app.load().connection).key).toBe(settings.key);
  expect(readFileSync(file, 'utf8')).not.toContain(settings.key);
  expect(new AuriSettings(dir, undefined).load().connection).toEqual({ ...settings, key: '' });
});

it('does not silently overwrite a locked, missing-key, or damaged profile', () => {
  const app = new AuriSettings(dir, secret);
  void app.save(settings);
  app.beforeQuit();
  const original = readFileSync(file, 'utf8');
  for (const key of ['locked' as const, undefined, randomBytes(32)]) {
    const other = new AuriSettings(dir, key);
    expect(other.load().warning).toMatch(/unlock/i);
    void other.save({ ...settings, key: 'replacement' });
    other.beforeQuit();
    expect(readFileSync(file, 'utf8')).toBe(original);
  }
  writeFileSync(file, 'invalid');
  expect(new AuriSettings(dir, secret).load().warning).toMatch(/unlock/i);
});

it('retains ChatGPT across workspaces and persists a rotated refresh token without exposing it', async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith('/revoke')) return new Response('');
      requests.push((options.body as URLSearchParams).get('refresh_token')!);
      return Response.json({ access_token: 'new-token', refresh_token: 'rotated-secret', expires_in: 10 });
    }),
  );
  const app = new AuriSettings(dir, secret);
  const account = chatGPT.restore({
    client: 'oaiapp_test',
    account: 'Sample',
    access: 'old-token',
    refresh: 'old-secret',
    expires: Date.now(),
  });
  void app.save({
    provider: 'chatgpt',
    endpoint: providers.chatgpt.endpoint,
    model: 'test-model',
    ...account,
  });
  app.beforeQuit();
  resetProviderSession();
  expect(await chatGPT.token(account.key)).toBe('new-token');
  const next = new AuriSettings(dir, secret);
  const { connection } = next.load();
  expect(connection.key).not.toBe(account.key);
  expect(connection.account).toBe('Sample');
  expect(await chatGPT.token(connection.key)).toBe('new-token');
  expect(requests).toEqual(['old-secret', 'rotated-secret']);
  expect(JSON.stringify(connection) + readFileSync(file, 'utf8')).not.toMatch(
    /new-token|rotated-secret|old-secret/,
  );
});

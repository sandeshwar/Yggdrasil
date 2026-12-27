import { randomUUID } from 'node:crypto';
import { constants, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Connection } from '../../shared/assistant.js';
import { endpointUrl, initialConnection, type ModelSource } from '../../shared/model.js';
import { protect, reveal, storePrivate, type ProfileKey } from '../protection.js';
import { chatGPT, type ChatGPTCredentials } from './chatgpt.js';

const context = 'auri-connection-v1';
const unavailable =
  'Unlock the system credential store and restart to save API keys and ChatGPT sign-in. They will only work until you quit.';
const locked =
  'Auri could not unlock the saved connection. Unlock the original profile and restart, or use Clear settings to forget it.';
const failed = 'Could not save the Auri connection. Check profile access before restarting.';

type Stored = Pick<Connection, 'provider' | 'endpoint' | 'model'> & {
  key?: string;
  session?: ChatGPTCredentials;
};

function check(value: Connection) {
  endpointUrl(value);
  if (
    typeof value.model !== 'string' ||
    value.model.length > 256 ||
    typeof value.key !== 'string' ||
    value.key.length > 8192 ||
    /[\r\n\0]/.test(value.model + value.key)
  )
    throw new Error('Invalid model settings.');
}

// One connection per desktop profile. The renderer receives a fresh handle for
// restored API keys, never the original secret or the contents of the profile file.
export class AuriSettings {
  private readonly file: string;
  private connection = initialConnection;
  private handle?: string;
  private blocked = false;
  private warning = '';
  private timer?: NodeJS.Timeout;
  private pending?: (warning: string) => void;

  constructor(
    dir: string,
    private readonly secret: ProfileKey,
  ) {
    this.file = join(dir, 'auri-connection.json');
    chatGPT.onRefresh = (handle) => {
      if (this.connection.provider === 'chatgpt' && this.connection.key === handle) this.flush();
    };
    try {
      const file = lstatSync(this.file, { throwIfNoEntry: false });
      if (!file) return;
      if (
        !file.isFile() ||
        file.nlink !== 1 ||
        file.size > 256 * 1024 ||
        (process.getuid && (file.uid !== process.getuid() || file.mode & 0o077))
      )
        throw new Error();
      const data = readFileSync(this.file, {
        encoding: 'utf8',
        flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      });
      const encrypted = data.startsWith('yg1.');
      const stored: Stored = JSON.parse(encrypted ? reveal(secret, context, data) : data);
      const { provider, endpoint, model } = stored;
      const value: Connection = { provider, endpoint, model, key: encrypted ? (stored.key ?? '') : '' };
      check(value);
      if (provider === 'chatgpt') {
        if (value.key) throw new Error();
        if (encrypted && stored.session) Object.assign(value, chatGPT.restore(stored.session));
      } else if (value.key) this.handle = randomUUID();
      this.connection = value;
    } catch {
      // A locked or unreadable file must not be silently replaced by defaults.
      this.blocked = true;
    }
  }

  private status() {
    if (this.blocked) return locked;
    if (this.warning) return this.warning;
    if (!this.secret || this.secret === 'locked') return unavailable;
    return '';
  }

  load() {
    const connection = this.handle
      ? { ...this.connection, key: '', savedKey: this.handle }
      : { ...this.connection };
    return { connection, warning: this.status() };
  }

  authorize<T extends ModelSource>(source: T): T {
    if (!source?.savedKey) return source;
    if (
      source.savedKey !== this.handle ||
      source.key !== '' ||
      source.provider !== this.connection.provider ||
      endpointUrl(source).href !== endpointUrl(this.connection).href
    )
      throw new Error('The saved key belongs to a different connection. Enter the key again.');
    return { ...source, key: this.connection.key };
  }

  save(input: Connection | null): Promise<string> {
    if (input === null) {
      this.connection = initialConnection;
      this.handle = undefined;
      this.cancelWrite();
      try {
        if (lstatSync(this.file, { throwIfNoEntry: false })) unlinkSync(this.file);
        this.blocked = false;
        this.warning = '';
      } catch {
        this.warning = 'Could not remove the saved connection. Check profile access and clear it again.';
      }
      return Promise.resolve(this.warning || this.status());
    }
    const { provider, endpoint, model, key } = this.authorize(input);
    const next: Connection = { provider, endpoint, model, key };
    check(next);
    if (provider === 'chatgpt' && key) next.account = chatGPT.credentials(key).account;
    this.handle = provider !== 'chatgpt' && key ? (input.savedKey ?? randomUUID()) : undefined;
    this.connection = next;
    this.cancelWrite();
    // Coalesce typing in the desktop process so switching workspaces cannot
    // discard a pending save. A normal quit flushes synchronously.
    return new Promise((resolve) => {
      this.pending = resolve;
      this.timer = setTimeout(() => this.flush(), 250);
    });
  }

  private cancelWrite() {
    clearTimeout(this.timer);
    this.pending?.('');
    this.pending = undefined;
  }

  flush() {
    clearTimeout(this.timer);
    if (!this.blocked && this.secret !== 'locked') {
      try {
        const { provider, endpoint, model, key } = this.connection;
        const stored: Stored = { provider, endpoint, model };
        // A new profile with no secure store can remember keyless settings.
        if (this.secret && key) {
          if (provider === 'chatgpt') stored.session = chatGPT.credentials(key);
          else stored.key = key;
        }
        const text = JSON.stringify(stored);
        storePrivate(this.file, this.secret ? protect(this.secret, context, text) : text);
        this.warning = '';
      } catch {
        this.warning = failed;
      }
    }
    this.pending?.(this.status());
    this.pending = undefined;
  }

  beforeQuit() {
    if (this.pending) this.flush();
  }
}

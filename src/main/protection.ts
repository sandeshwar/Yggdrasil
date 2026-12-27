import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// undefined means a new profile on a host without an OS credential store.
// A locked profile must never silently regenerate keys or downgrade its data.
export type ProfileKey = Uint8Array | 'locked' | undefined;
export interface SystemStorage {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend(): string;
  encryptString(s: string): Buffer;
  decryptString(value: Buffer): string;
}
const locked =
  'Protected profile unavailable. Unlock the operating system credential store or restore the original profile.';
export function storePrivate(file: string, bytes: Buffer | string) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* No key material in error messages. */
    }
    throw e;
  }
}
export function profileKey(
  dir: string,
  storage: SystemStorage,
  platform: NodeJS.Platform = process.platform,
): ProfileKey {
  const file = join(dir, 'notes-key.os');
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (
      !storage.isEncryptionAvailable() ||
      (platform === 'linux' &&
        !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(storage.getSelectedStorageBackend()))
    )
      return stat ? 'locked' : undefined;
    if (
      stat &&
      (!stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 16384 ||
        (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)))
    )
      return 'locked';
    if (!stat) {
      const raw = randomBytes(32).toString('base64');
      const encrypted = storage.encryptString(raw);
      if (storage.decryptString(encrypted) !== raw) return 'locked';
      storePrivate(file, encrypted);
    }
    const raw = storage.decryptString(
      readFileSync(file, { flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) }),
    );
    const key = Buffer.from(raw, 'base64');
    return key.length === 32 && key.toString('base64') === raw ? key : 'locked';
  } catch {
    return 'locked';
  }
}
export function protect(key: ProfileKey, context: string, plain: string) {
  if (!key || key === 'locked') throw new Error(locked);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  const payload = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return 'yg1.' + Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString('base64');
}
export function reveal(key: ProfileKey, context: string, ciphertext: string) {
  if (!key || key === 'locked' || !ciphertext.startsWith('yg1.')) throw new Error(locked);
  try {
    const data = Buffer.from(ciphertext.slice(4), 'base64');
    if (data.length < 28 || data.toString('base64') !== ciphertext.slice(4)) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(locked);
  }
}

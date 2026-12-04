import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.ts';

function encryptionKey(): Buffer {
  if (!env.SEB_KEYS_ENCRYPTION_KEY) throw new Error('SEB_KEYS_ENCRYPTION_KEY is not configured.');
  const key = Buffer.from(env.SEB_KEYS_ENCRYPTION_KEY, 'base64');
  if (key.length !== 32) throw new Error('SEB_KEYS_ENCRYPTION_KEY must decode to 32 bytes.');
  return key;
}

export function encryptBrowserExamKeys(keys: string[]) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(keys), 'utf8'), cipher.final()]);
  return { encrypted: encrypted.toString('base64'), iv: iv.toString('hex'), authTag: cipher.getAuthTag().toString('hex') };
}

export function verifySebRequest(requestUrl: string, requestHash: string | undefined, encryptedKeys: string | null, iv: string | null, authTag: string | null): boolean {
  if (!requestHash || !/^[a-f0-9]{64}$/i.test(requestHash) || !encryptedKeys || !iv || !authTag) return false;
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'hex'));
    decipher.setAuthTag(Buffer.from(authTag, 'hex'));
    const raw = Buffer.concat([decipher.update(Buffer.from(encryptedKeys, 'base64')), decipher.final()]).toString('utf8');
    const keys = JSON.parse(raw) as unknown;
    if (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string')) return false;
    const supplied = Buffer.from(requestHash, 'hex');
    return keys.some((key) => {
      const expected = createHash('sha256').update(requestUrl, 'utf8').update(key, 'utf8').digest();
      return supplied.length === expected.length && timingSafeEqual(supplied, expected);
    });
  } catch { return false; }
}

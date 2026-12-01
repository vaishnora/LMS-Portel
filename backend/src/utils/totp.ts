import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIOD_SECONDS = 30;

export function createTotpSecret(): string {
  const bytes = randomBytes(20);
  let bits = 0; let value = 0; let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { output += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

function decodeBase32(value: string): Buffer {
  let bits = 0; let buffer = 0; const bytes: number[] = [];
  for (const character of value.replaceAll('=', '').toUpperCase()) {
    const digit = BASE32.indexOf(character);
    if (digit < 0) throw new Error('Invalid TOTP secret.');
    buffer = (buffer << 5) | digit; bits += 5;
    if (bits >= 8) { bytes.push((buffer >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
}

function encryptionKey(): Buffer {
  const raw = process.env.ADMIN_MFA_ENCRYPTION_KEY;
  if (!raw) throw new Error('ADMIN_MFA_ENCRYPTION_KEY is required to enable admin MFA.');
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('ADMIN_MFA_ENCRYPTION_KEY must encode exactly 32 random bytes (base64 or 64-character hex).');
  return key;
}

export function encryptTotpSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptTotpSecret(payload: string): string {
  const [version, ivText, tagText, dataText] = payload.split('.');
  if (version !== 'v1' || !ivText || !tagText || !dataText) throw new Error('Stored TOTP secret has an unsupported format.');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivText, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataText, 'base64url')), decipher.final()]).toString('utf8');
}

function totpAt(secret: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decodeBase32(secret)).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const number = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, '0');
}

export function verifyTotp(secret: string, candidate: string, now = Date.now()): boolean {
  if (!/^\d{6}$/.test(candidate)) return false;
  const supplied = Buffer.from(candidate);
  const counter = Math.floor(now / 1000 / PERIOD_SECONDS);
  for (const drift of [-1, 0, 1]) {
    if (timingSafeEqual(supplied, Buffer.from(totpAt(secret, counter + drift)))) return true;
  }
  return false;
}

export function makeOtpAuthUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Vaishnora:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=Vaishnora&algorithm=SHA1&digits=6&period=${PERIOD_SECONDS}`;
}

export function createRecoveryCode(): string {
  const value = randomBytes(10).toString('hex').toUpperCase();
  return `${value.slice(0, 5)}-${value.slice(5, 10)}-${value.slice(10, 15)}-${value.slice(15)}`;
}

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const IV_BYTES = 12;
const KEY_BYTES = 32;
const AUTH_TAG_BYTES = 16;

export type RandomBytesFn = (size: number) => Buffer;

function decodeMasterKey(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(`Encryption key must decode to ${KEY_BYTES} bytes, got ${key.length}`);
  }
  return key;
}

/**
 * Generates a new endpoint signing secret with the `whsec_` prefix.
 */
export function generateSigningSecret(rng: RandomBytesFn = randomBytes): string {
  return `whsec_${rng(KEY_BYTES).toString('base64url')}`;
}

/**
 * Encrypts a plaintext secret using AES-256-GCM.
 * Returns `version.iv.tag.ciphertext` (base64-encoded parts).
 */
export function encryptSecret(
  plaintext: string,
  keyBase64: string,
  keyVersion: string,
  rng: RandomBytesFn = randomBytes,
): { ciphertext: string; keyVersion: string } {
  const key = decodeMasterKey(keyBase64);
  const iv = rng(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    keyVersion,
    ciphertext: [
      keyVersion,
      iv.toString('base64'),
      tag.toString('base64'),
      encrypted.toString('base64'),
    ].join('.'),
  };
}

/**
 * Decrypts a `version.iv.tag.ciphertext` payload encrypted by encryptSecret.
 */
export function decryptSecret(payload: string, keyBase64: string): string {
  const parts = payload.split('.');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted secret format');
  }

  const [_version, ivB64, tagB64, dataB64] = parts;
  const key = decodeMasterKey(keyBase64);
  const iv = Buffer.from(ivB64!, 'base64');
  const tag = Buffer.from(tagB64!, 'base64');
  const data = Buffer.from(dataB64!, 'base64');

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(tag);

  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

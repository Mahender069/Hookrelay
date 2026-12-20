import { randomBytes } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { decryptSecret, encryptSecret, generateSigningSecret } from './secrets.js';

const testKey = randomBytes(32).toString('base64');
const otherKey = randomBytes(32).toString('base64');

describe('secrets', () => {
  it('generates whsec_ prefixed secrets with 32 random bytes', () => {
    const s1 = generateSigningSecret();
    const s2 = generateSigningSecret();
    expect(s1).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(s1).not.toBe(s2);
  });

  it('encrypts and decrypts round-trip with distinct ciphertexts per call', () => {
    const secret = generateSigningSecret();
    const enc1 = encryptSecret(secret, testKey, 'v1');
    const enc2 = encryptSecret(secret, testKey, 'v1');

    expect(enc1.ciphertext).not.toBe(secret);
    expect(enc1.ciphertext).not.toBe(enc2.ciphertext);
    expect(enc1.ciphertext.split('.')).toHaveLength(4);
    expect(decryptSecret(enc1.ciphertext, testKey)).toBe(secret);
    expect(decryptSecret(enc2.ciphertext, testKey)).toBe(secret);
  });

  it('fails decryption on tampered ciphertext or wrong key', () => {
    const secret = generateSigningSecret();
    const { ciphertext } = encryptSecret(secret, testKey, 'v1');

    const parts = ciphertext.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');

    expect(() => decryptSecret(parts.join('.'), testKey)).toThrow();
    expect(() => decryptSecret(ciphertext, otherKey)).toThrow();
  });
});

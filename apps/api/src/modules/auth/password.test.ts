import { describe, it, expect } from 'vitest';
import { hashPassword, verifyDummyPassword, verifyPassword } from './password.js';

describe('password hashing (Argon2id)', () => {
  it('hashes and verifies a password', async () => {
    const hash = await hashPassword('correct-horse-battery-staple');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'correct-horse-battery-staple')).toBe(true);
    expect(await verifyPassword(hash, 'wrong-password')).toBe(false);
  });

  it('handles dummy verification without throwing', async () => {
    await expect(verifyDummyPassword('any-password')).resolves.toBeUndefined();
  });
});

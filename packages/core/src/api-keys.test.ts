import { describe, it, expect } from 'vitest';
import { extractApiKeyPrefix, generateApiKey, verifyApiKey } from './api-keys.js';

const PEPPER = 'test-pepper-at-least-16-chars';

describe('api-keys', () => {
  it('generates hr_live_<prefix>_<secret> keys and verifies them', () => {
    const { fullKey, keyPrefix, keyHash } = generateApiKey(PEPPER);

    expect(fullKey).toMatch(/^hr_live_[0-9a-f]{8}_[A-Za-z0-9_-]{43}$/);
    expect(keyPrefix).toMatch(/^hr_live_[0-9a-f]{8}$/);
    expect(extractApiKeyPrefix(fullKey)).toBe(keyPrefix);
    expect(verifyApiKey(fullKey, keyHash, PEPPER)).toBe(true);
    expect(verifyApiKey(`${fullKey}x`, keyHash, PEPPER)).toBe(false);
    expect(verifyApiKey(fullKey, keyHash, 'wrong-pepper-value')).toBe(false);
  });

  it('returns null prefix for malformed keys', () => {
    expect(extractApiKeyPrefix('not-a-key')).toBeNull();
    expect(extractApiKeyPrefix('hr_live_short_abc')).toBeNull();
    expect(extractApiKeyPrefix('hr_live_12345678_')).toBeNull();
  });
});

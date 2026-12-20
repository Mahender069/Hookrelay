import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const API_KEY_MARKER = 'hr_live_';
const PREFIX_HEX_BYTES = 4; // 8 hex chars
const SECRET_BYTES = 32;

export interface GeneratedApiKey {
  fullKey: string;
  keyPrefix: string;
  keyHash: string;
}

/**
 * Computes the server-peppered HMAC-SHA256 hash of a full API key.
 */
export function hashApiKey(fullKey: string, pepper: string): string {
  return createHmac('sha256', pepper).update(fullKey).digest('hex');
}

/**
 * Generates a new API key (`hr_live_<8-char prefix>_<secret>`) and its lookup prefix + HMAC hash.
 */
export function generateApiKey(
  pepper: string,
  rng: (size: number) => Buffer = randomBytes,
): GeneratedApiKey {
  const shortPrefix = rng(PREFIX_HEX_BYTES).toString('hex');
  const secret = rng(SECRET_BYTES).toString('base64url');
  const keyPrefix = `${API_KEY_MARKER}${shortPrefix}`;
  const fullKey = `${keyPrefix}_${secret}`;
  const keyHash = hashApiKey(fullKey, pepper);

  return { fullKey, keyPrefix, keyHash };
}

/**
 * Extracts the indexed `key_prefix` (`hr_live_<8 hex chars>`) from a raw bearer key,
 * or returns null if the key format is invalid.
 */
export function extractApiKeyPrefix(fullKey: string): string | null {
  if (!fullKey.startsWith(API_KEY_MARKER)) {
    return null;
  }
  const rest = fullKey.slice(API_KEY_MARKER.length);
  const underscoreIdx = rest.indexOf('_');
  if (underscoreIdx !== 8 || rest.length <= 9) {
    return null;
  }
  const shortPrefix = rest.slice(0, 8);
  if (!/^[0-9a-f]{8}$/.test(shortPrefix)) {
    return null;
  }
  return `${API_KEY_MARKER}${shortPrefix}`;
}

/**
 * Verifies a raw API key against its stored HMAC hash in constant time.
 */
export function verifyApiKey(fullKey: string, storedHash: string, pepper: string): boolean {
  const expectedHex = hashApiKey(fullKey, pepper);
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(storedHash, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

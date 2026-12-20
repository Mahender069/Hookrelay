import { randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encodeTime(nowMs: number): string {
  let time = nowMs;
  let out = '';
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[time % 32]! + out;
    time = Math.floor(time / 32);
  }
  return out;
}

function encodeRandom(bytes: Buffer): string {
  // 80 bits (10 bytes) -> 16 Crockford base32 characters
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(buffer >> bits) & 0x1f]!;
    }
  }
  return out;
}

export type PublicIdPrefix = 'evt' | 'dlv';

/**
 * Generates a prefixed ULID public identifier (`evt_<ulid>` or `dlv_<ulid>`).
 */
export function newPublicId(
  prefix: PublicIdPrefix,
  nowMs: number = Date.now(),
  rng: (size: number) => Buffer = randomBytes,
): string {
  const ulid = `${encodeTime(nowMs)}${encodeRandom(rng(10))}`;
  return `${prefix}_${ulid}`;
}

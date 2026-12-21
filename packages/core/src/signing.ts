import { createHmac, timingSafeEqual } from 'node:crypto';

export function signPayload(secret: string, timestampSec: number, rawBody: string): string {
  const mac = createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex');
  return `v1=${mac}`;
}

export function verifySignature(
  secret: string,
  timestampSec: number,
  rawBody: string,
  header: string,
  toleranceSec = 300,
  nowSec = Date.now() / 1000,
): boolean {
  if (Math.abs(nowSec - timestampSec) > toleranceSec) return false;
  const expected = Buffer.from(signPayload(secret, timestampSec, rawBody));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

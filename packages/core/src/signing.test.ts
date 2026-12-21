import { describe, expect, it } from 'vitest';
import { signPayload, verifySignature } from './signing.js';

describe('webhook signing', () => {
  it('signs and verifies the exact body bytes', () => {
    const raw = '{"id":"evt_1","data":{"b":2,"a":1}}';
    const signature = signPayload('whsec_test', 1000, raw);
    expect(verifySignature('whsec_test', 1000, raw, signature, 300, 1001)).toBe(true);
    expect(verifySignature('whsec_test', 1000, `${raw} `, signature, 300, 1001)).toBe(false);
    expect(verifySignature('whsec_wrong', 1000, raw, signature, 300, 1001)).toBe(false);
  });

  it('rejects timestamps outside the replay window', () => {
    const signature = signPayload('whsec_test', 1000, '{}');
    expect(verifySignature('whsec_test', 1000, '{}', signature, 300, 1301)).toBe(false);
  });
});

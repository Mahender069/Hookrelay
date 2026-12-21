import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256 } from './canonical-json.js';

describe('canonicalJson', () => {
  it('sorts object keys recursively and preserves array order', () => {
    expect(canonicalJson({ z: 1, a: { y: 2, x: 3 }, items: [2, 1] })).toBe(
      '{"a":{"x":3,"y":2},"items":[2,1],"z":1}',
    );
  });

  it('hashes the canonical representation consistently', () => {
    expect(sha256(canonicalJson({ b: true, a: 1 }))).toBe(
      'd918e8d1a9eb1f54b583326cad9950c771474b5c8ac1072bb0f2a0ad148d6de5',
    );
  });
});

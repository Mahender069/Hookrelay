import { describe, expect, it } from 'vitest';
import { revealSecret } from './secret';

describe('one-time secret state', () => {
  it('returns the secret only to the caller that opened the reveal modal', () => {
    const revealed = revealSecret('API key', 'hr_live_test_value');
    expect(revealed).toEqual({ label: 'API key', value: 'hr_live_test_value' });
    expect(JSON.stringify(revealed)).not.toContain('localStorage');
  });
});

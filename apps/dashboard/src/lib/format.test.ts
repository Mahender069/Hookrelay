import { describe, expect, it } from 'vitest';
import { safeJson, statusLabel, utcTitle } from './format';

describe('dashboard formatting helpers', () => {
  it('guards the JSON viewer from unbounded payloads', () => {
    const result = safeJson({ body: 'x'.repeat(100) }, 20);
    expect(result.truncated).toBe(true);
    expect(result.text).toContain('truncated for safety');
  });

  it('keeps UTC available for timestamp hover text and labels statuses', () => {
    expect(utcTitle('2026-12-22T00:00:00.000Z')).toBe('2026-12-22T00:00:00.000Z');
    expect(statusLabel('RETRY_WAIT')).toBe('retry wait');
  });
});

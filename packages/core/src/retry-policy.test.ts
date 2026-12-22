import { describe, expect, it } from 'vitest';
import {
  backoffDelayMs,
  canTransition,
  classifyError,
  classifyStatus,
  decideNext,
  parseRetryAfter,
} from './index.js';

describe('retry policy', () => {
  it('classifies the complete HTTP status table', () => {
    expect(classifyStatus(204)).toBe('SUCCEEDED');
    expect(classifyStatus(408)).toBe('RETRYABLE_FAILURE');
    expect(classifyStatus(425)).toBe('RETRYABLE_FAILURE');
    expect(classifyStatus(429)).toBe('RETRYABLE_FAILURE');
    expect(classifyStatus(503)).toBe('RETRYABLE_FAILURE');
    expect(classifyStatus(301)).toBe('PERMANENT_FAILURE');
    expect(classifyStatus(404)).toBe('PERMANENT_FAILURE');
  });

  it('classifies transport failures and permanent destination failures', () => {
    expect(classifyError('TIMEOUT')).toBe('RETRYABLE_FAILURE');
    expect(classifyError('CONNECTION_REFUSED')).toBe('RETRYABLE_FAILURE');
    expect(classifyError('DNS_NOT_FOUND')).toBe('RETRYABLE_FAILURE');
    expect(classifyError('BLOCKED_DESTINATION')).toBe('PERMANENT_FAILURE');
    expect(classifyError('TLS_ERROR')).toBe('PERMANENT_FAILURE');
  });

  it('uses full jitter with a one-second floor and exponential cap', () => {
    const cfg = { baseDelayMs: 5000, maxDelayMs: 60_000 };
    expect(backoffDelayMs(1, cfg, () => 0)).toBe(1000);
    expect(backoffDelayMs(3, cfg, () => 0.5)).toBe(10_000);
    expect(backoffDelayMs(30, cfg, () => 1)).toBe(60_000);
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      const ceiling = Math.min(cfg.maxDelayMs, cfg.baseDelayMs * 2 ** (attempt - 1));
      const value = backoffDelayMs(attempt, cfg, () => 0.999999);
      expect(value).toBeGreaterThanOrEqual(1000);
      expect(value).toBeLessThanOrEqual(ceiling);
    }
  });

  it('honors the larger of backoff and Retry-After for 429 and 503', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(parseRetryAfter('3', now, 10000)).toBe(3000);
    expect(
      decideNext({
        outcome: 'RETRYABLE_FAILURE',
        statusCode: 429,
        retryAfter: '3',
        attemptCount: 1,
        maxAttempts: 2,
        now,
        random: () => 0.5,
        config: { baseDelayMs: 100, maxDelayMs: 10000 },
      }).nextAttemptAt?.toISOString(),
    ).toBe('2026-01-01T00:00:03.000Z');
    expect(
      decideNext({
        outcome: 'RETRYABLE_FAILURE',
        statusCode: 503,
        retryAfter: '6',
        attemptCount: 1,
        maxAttempts: 2,
        now,
        random: () => 0.9,
        config: { baseDelayMs: 5000, maxDelayMs: 10000 },
      }).nextAttemptAt?.toISOString(),
    ).toBe('2026-01-01T00:00:06.000Z');
    expect(parseRetryAfter('not-a-date', now, 10000)).toBeUndefined();
    expect(
      decideNext({
        outcome: 'RETRYABLE_FAILURE',
        attemptCount: 2,
        maxAttempts: 2,
        now,
        random: () => 0,
        config: { baseDelayMs: 100, maxDelayMs: 1000 },
      }).status,
    ).toBe('FAILED');
  });

  it('enforces the full delivery transition table', () => {
    const statuses = ['PENDING', 'PROCESSING', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED', 'CANCELLED'];
    const legal = new Set([
      'PENDING->PROCESSING',
      'PENDING->CANCELLED',
      'PROCESSING->SUCCEEDED',
      'PROCESSING->RETRY_WAIT',
      'PROCESSING->FAILED',
      'PROCESSING->CANCELLED',
      'RETRY_WAIT->PENDING',
      'RETRY_WAIT->CANCELLED',
      'FAILED->PENDING',
      'CANCELLED->PENDING',
    ]);
    for (const from of statuses) {
      for (const to of statuses) {
        expect(canTransition(from, to)).toBe(legal.has(`${from}->${to}`));
      }
    }
  });
});

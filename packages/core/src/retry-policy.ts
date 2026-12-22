export type AttemptOutcome = 'SUCCEEDED' | 'RETRYABLE_FAILURE' | 'PERMANENT_FAILURE';

/** Supports the names used by the public design and the existing env mapping. */
export interface RetryConfig {
  baseDelayMs?: number;
  maxDelayMs?: number;
  baseMs?: number;
  maxMs?: number;
}

function baseDelay(config: RetryConfig): number {
  return config.baseDelayMs ?? config.baseMs ?? 5_000;
}

function maxDelay(config: RetryConfig): number {
  return config.maxDelayMs ?? config.maxMs ?? 3_600_000;
}

export function classifyStatus(status: number): AttemptOutcome {
  if (status >= 200 && status < 300) return 'SUCCEEDED';
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return 'RETRYABLE_FAILURE';
  }
  return 'PERMANENT_FAILURE';
}

const RETRYABLE_ERROR_CODES = new Set([
  'TIMEOUT',
  'CONNECTION_ERROR',
  'CONNECTION_REFUSED',
  'CONNECTION_RESET',
  'DNS_TEMP',
  'DNS_NOT_FOUND',
  'DNS_NXDOMAIN',
]);

export function classifyError(code: string | null | undefined): AttemptOutcome {
  return code && RETRYABLE_ERROR_CODES.has(code) ? 'RETRYABLE_FAILURE' : 'PERMANENT_FAILURE';
}

export function backoffDelayMs(
  attemptNumber: number,
  config: RetryConfig,
  random: () => number,
): number {
  const ceiling = Math.min(
    maxDelay(config),
    baseDelay(config) * 2 ** Math.max(0, attemptNumber - 1),
  );
  const roll = Math.max(0, Math.min(1, random()));
  // A one-second floor prevents a zero-jitter result from becoming a hot loop.
  return Math.max(1_000, Math.floor(roll * ceiling));
}

export function parseRetryAfter(
  value: string | undefined,
  now: Date,
  maxDelayMs: number,
): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const milliseconds = /^\d+$/.test(trimmed)
    ? Number(trimmed) * 1_000
    : Date.parse(trimmed) - now.getTime();
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return undefined;
  return Math.min(milliseconds, maxDelayMs);
}

export interface RetryDecision {
  status: 'SUCCEEDED' | 'RETRY_WAIT' | 'FAILED';
  nextAttemptAt: Date | null;
}

export interface DecideNextInput {
  outcome: AttemptOutcome;
  statusCode?: number;
  errorCode?: string | null;
  retryAfter?: string;
  attemptCount: number;
  maxAttempts: number;
  now: Date;
  random: () => number;
  config: RetryConfig;
}

export function decideNext(input: DecideNextInput): RetryDecision {
  if (input.outcome === 'SUCCEEDED') return { status: 'SUCCEEDED', nextAttemptAt: null };
  if (input.outcome !== 'RETRYABLE_FAILURE' || input.attemptCount >= input.maxAttempts) {
    return { status: 'FAILED', nextAttemptAt: null };
  }

  const configuredMaxDelay = maxDelay(input.config);
  const backoff = backoffDelayMs(input.attemptCount, input.config, input.random);
  const retryAfter =
    input.statusCode === 429 || input.statusCode === 503
      ? parseRetryAfter(input.retryAfter, input.now, configuredMaxDelay)
      : undefined;
  const delay = Math.min(configuredMaxDelay, Math.max(backoff, retryAfter ?? 0));
  return {
    status: 'RETRY_WAIT',
    nextAttemptAt: new Date(input.now.getTime() + delay),
  };
}

import type { NextFunction, Request, Response } from 'express';
import type { Env } from '@hookrelay/config';
import { appMetrics, type Logger } from '@hookrelay/observability';
import type { Redis } from 'ioredis';
import { AppError } from '../errors/app-error.js';

const TOKEN_BUCKET_SCRIPT = `
local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local refill = tonumber(ARGV[3])
local tokens = tonumber(redis.call('HGET', KEYS[1], 'tokens')) or capacity
local updated = tonumber(redis.call('HGET', KEYS[1], 'updated')) or now
tokens = math.min(capacity, tokens + math.max(0, now - updated) * refill)
local allowed = 0
local retry = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
else
  retry = math.ceil((1 - tokens) / refill)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'updated', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / refill) * 2000)
return { allowed, retry }
`;

/** One atomic token bucket per organization; Redis failures fail open by design. */
export function createIngestRateLimiter(redis: Redis, env: Env, logger: Logger) {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    const organizationId = res.locals.organizationId as string | undefined;
    if (!organizationId) {
      next(new AppError('INTERNAL', 500, 'Organization context missing'));
      return;
    }

    const rate = env.INGEST_RATE_LIMIT_PER_SEC;
    try {
      const now = Date.now();
      const result = (await redis.eval(
        TOKEN_BUCKET_SCRIPT,
        1,
        `rl:ingest:${organizationId}`,
        now,
        rate,
        rate / 1000,
      )) as [number, number];
      if (Number(result[0]) !== 1) {
        const retrySeconds = Math.max(1, Math.ceil(Number(result[1]) / 1000));
        res.setHeader('Retry-After', String(retrySeconds));
        next(new AppError('RATE_LIMITED', 429, 'Ingestion rate limit exceeded'));
        return;
      }
      next();
    } catch (error) {
      appMetrics.redisFailopen.inc();
      logger.warn({ error, organizationId }, 'ingestion rate limiter unavailable; failing open');
      next();
    }
  };
}

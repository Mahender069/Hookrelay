import type { NextFunction, Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { AppError } from '../errors/app-error.js';

export interface AuthRateLimitOptions {
  redis: Redis;
  windowSecs?: number;
  maxIpAttempts?: number;
  maxEmailAttempts?: number;
}

/**
 * Redis-backed fixed-window rate limiter for auth endpoints (/login, /register).
 * Fails CLOSED when Redis is unavailable (decisions.md D20).
 */
export function createAuthRateLimiter(options: AuthRateLimitOptions) {
  const windowSecs = options.windowSecs ?? 60;
  const maxIp = options.maxIpAttempts ?? 20;
  const maxEmail = options.maxEmailAttempts ?? 10;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const ip = req.ip || 'unknown';
    const rawEmail =
      typeof (req.body as { email?: unknown } | undefined)?.email === 'string'
        ? (req.body as { email: string }).email.trim().toLowerCase()
        : null;

    const ipKey = `rl:auth:ip:${ip}`;
    const emailKey = rawEmail ? `rl:auth:email:${rawEmail}` : null;

    try {
      if (options.redis.status === 'wait') {
        await options.redis.connect();
      }

      const ipCount = await options.redis.incr(ipKey);
      if (ipCount === 1) {
        await options.redis.expire(ipKey, windowSecs);
      }

      let emailCount = 0;
      if (emailKey) {
        emailCount = await options.redis.incr(emailKey);
        if (emailCount === 1) {
          await options.redis.expire(emailKey, windowSecs);
        }
      }

      if (ipCount > maxIp || emailCount > maxEmail) {
        res.setHeader('Retry-After', String(windowSecs));
        next(new AppError('RATE_LIMITED', 429, 'Too many authentication attempts'));
        return;
      }

      next();
    } catch {
      // Auth rate limiting fails closed if Redis is unreachable.
      next(new AppError('INTERNAL', 503, 'Authentication service temporarily unavailable'));
    }
  };
}

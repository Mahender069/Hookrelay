import type { NextFunction, Request, Response } from 'express';
import type { Env } from '@hookrelay/config';
import { extractApiKeyPrefix, verifyApiKey } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';
import { AppError } from '../errors/app-error.js';

const LAST_USED_THROTTLE_MS = 60_000;

/**
 * Authenticates an API key from `Authorization: Bearer hr_live_...`.
 * Attaches `res.locals.organizationId` and `res.locals.apiKeyId` on success.
 */
export function createAuthenticateApiKey(prisma: PrismaClient, env: Env) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next(new AppError('UNAUTHENTICATED', 401, 'Missing Bearer API key'));
      return;
    }

    const fullKey = authHeader.slice('Bearer '.length).trim();
    const keyPrefix = extractApiKeyPrefix(fullKey);
    if (!keyPrefix) {
      next(new AppError('UNAUTHENTICATED', 401, 'Invalid API key'));
      return;
    }

    const record = await prisma.apiKey.findUnique({
      where: { keyPrefix },
      select: {
        id: true,
        organizationId: true,
        keyHash: true,
        expiresAt: true,
        revokedAt: true,
        lastUsedAt: true,
      },
    });

    const now = new Date();
    if (
      !record ||
      record.revokedAt !== null ||
      (record.expiresAt !== null && record.expiresAt <= now) ||
      !verifyApiKey(fullKey, record.keyHash, env.API_KEY_PEPPER)
    ) {
      next(new AppError('UNAUTHENTICATED', 401, 'Invalid, expired, or revoked API key'));
      return;
    }

    // Throttle lastUsedAt updates to at most once per minute per key.
    if (
      !record.lastUsedAt ||
      now.getTime() - record.lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS
    ) {
      const cutoff = new Date(now.getTime() - LAST_USED_THROTTLE_MS);
      await prisma.apiKey.updateMany({
        where: {
          id: record.id,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }],
        },
        data: { lastUsedAt: now },
      });
    }

    res.locals.organizationId = record.organizationId;
    res.locals.apiKeyId = record.id;
    next();
  };
}

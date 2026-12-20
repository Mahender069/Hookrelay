import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Env } from '@hookrelay/config';
import type { PrismaClient } from '@hookrelay/database';
import { AppError } from '../errors/app-error.js';

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Authenticates a dashboard session from the HttpOnly session cookie.
 * Attaches `res.locals.userId` on success.
 */
export function createAuthenticateSession(prisma: PrismaClient, env: Env) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawToken = parseCookieValue(req.header('cookie'), env.SESSION_COOKIE_NAME);
    if (!rawToken) {
      next(new AppError('UNAUTHENTICATED', 401, 'Authentication required'));
      return;
    }

    const tokenHash = hashSessionToken(rawToken);
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, expiresAt: true },
    });

    if (!session || session.expiresAt <= new Date()) {
      next(new AppError('UNAUTHENTICATED', 401, 'Session is invalid or expired'));
      return;
    }

    res.locals.userId = session.userId;
    next();
  };
}

import type { NextFunction, Request, Response } from 'express';
import type { Env } from '@hookrelay/config';
import { z } from '@hookrelay/contracts';
import type { OrganizationRole, PrismaClient } from '@hookrelay/database';
import { AppError } from '../errors/app-error.js';

const ROLE_RANK: Record<OrganizationRole, number> = {
  VIEWER: 1,
  DEVELOPER: 2,
  ADMIN: 3,
  OWNER: 4,
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const uuidSchema = z.string().uuid();

/**
 * Verifies CSRF headers on mutating cookie-authenticated requests,
 * validates `X-Organization-Id`, and enforces minimum organization role.
 */
export function createRequireMembership(prisma: PrismaClient, env: Env) {
  return (minRole: OrganizationRole) => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      if (MUTATING_METHODS.has(req.method)) {
        const origin = req.header('origin');
        const requestedWith = req.header('x-requested-with');
        if (origin !== env.DASHBOARD_ORIGIN || requestedWith !== 'hookrelay-dashboard') {
          next(new AppError('FORBIDDEN', 403, 'CSRF validation failed'));
          return;
        }
      }

      const userId = res.locals.userId;
      if (typeof userId !== 'string') {
        next(new AppError('UNAUTHENTICATED', 401, 'Authentication required'));
        return;
      }

      const rawOrgId = req.header('x-organization-id');
      const parsedOrg = uuidSchema.safeParse(rawOrgId);
      if (!parsedOrg.success) {
        next(new AppError('BAD_REQUEST', 400, 'Missing or invalid X-Organization-Id header'));
        return;
      }

      const membership = await prisma.organizationMember.findUnique({
        where: {
          organizationId_userId: {
            organizationId: parsedOrg.data,
            userId,
          },
        },
        select: { role: true },
      });

      if (!membership || ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
        next(new AppError('FORBIDDEN', 403, 'Insufficient organization permissions'));
        return;
      }

      res.locals.organizationId = parsedOrg.data;
      res.locals.role = membership.role;
      next();
    };
  };
}

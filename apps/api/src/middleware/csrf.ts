import type { NextFunction, Request, Response } from 'express';
import type { Env } from '@hookrelay/config';
import { AppError } from '../errors/app-error.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Enforces Origin allowlist and custom header check on mutating cookie-authenticated requests.
 */
export function createCsrfCheck(env: Env) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (MUTATING_METHODS.has(req.method)) {
      const origin = req.header('origin');
      const requestedWith = req.header('x-requested-with');
      if (origin !== env.DASHBOARD_ORIGIN || requestedWith !== 'hookrelay-dashboard') {
        next(new AppError('FORBIDDEN', 403, 'CSRF validation failed'));
        return;
      }
    }
    next();
  };
}

import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from '@hookrelay/contracts';
import { AppError } from '../errors/app-error.js';

export interface ValidateSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

/**
 * Validates request body, query, and params against Zod schemas,
 * throwing a 422 VALIDATION_ERROR on failure.
 */
export function validate(schemas: ValidateSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const details: { path: string; message: string }[] = [];

    if (schemas.params) {
      const parsed = schemas.params.safeParse(req.params);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          details.push({ path: issue.path.join('.') || 'params', message: issue.message });
        }
      } else {
        req.params = parsed.data;
      }
    }

    if (schemas.query) {
      const parsed = schemas.query.safeParse(req.query);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          details.push({ path: issue.path.join('.') || 'query', message: issue.message });
        }
      } else {
        Object.assign(req.query, parsed.data);
      }
    }

    if (schemas.body) {
      const parsed = schemas.body.safeParse(req.body);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          details.push({ path: issue.path.join('.') || 'body', message: issue.message });
        }
      } else {
        req.body = parsed.data;
      }
    }

    if (details.length > 0) {
      next(new AppError('VALIDATION_ERROR', 422, 'Request validation failed', details));
      return;
    }

    next();
  };
}

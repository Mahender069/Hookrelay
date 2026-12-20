import { Router, type RequestHandler } from 'express';
import { loginSchema, registerSchema } from '@hookrelay/contracts';
import { validate } from '../../middleware/validate.js';
import type { AuthController } from './auth.controller.js';

export function createAuthRouter(
  controller: AuthController,
  authenticateSession: RequestHandler,
  authRateLimiter: RequestHandler,
): Router {
  const router = Router();

  router.post(
    '/auth/register',
    authRateLimiter,
    validate({ body: registerSchema }),
    controller.register,
  );

  router.post(
    '/auth/login',
    authRateLimiter,
    validate({ body: loginSchema }),
    controller.login,
  );

  router.post('/auth/logout', controller.logout);

  router.get('/me', authenticateSession, controller.me);

  return router;
}

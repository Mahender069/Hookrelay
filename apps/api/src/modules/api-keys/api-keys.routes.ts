import { Router, type RequestHandler } from 'express';
import { apiKeyIdParamSchema, createApiKeySchema } from '@hookrelay/contracts';
import type { OrganizationRole } from '@hookrelay/database';
import { validate } from '../../middleware/validate.js';
import type { ApiKeysController } from './api-keys.controller.js';

type RequireMembership = ReturnType<
  typeof import('../../middleware/require-membership.js').createRequireMembership
>;

export function createApiKeysRouter(
  controller: ApiKeysController,
  authenticateSession: RequestHandler,
  requireMembership: RequireMembership,
): Router {
  const router = Router();
  const requireRole = (role: OrganizationRole) => requireMembership(role);

  router.use(authenticateSession);

  router.post(
    '/',
    requireRole('ADMIN'),
    validate({ body: createApiKeySchema }),
    controller.create,
  );

  router.get('/', requireRole('VIEWER'), controller.list);

  router.delete(
    '/:keyId',
    requireRole('ADMIN'),
    validate({ params: apiKeyIdParamSchema }),
    controller.revoke,
  );

  return router;
}

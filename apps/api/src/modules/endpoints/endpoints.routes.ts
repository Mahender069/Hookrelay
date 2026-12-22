import { Router } from 'express';
import {
  createEndpointSchema,
  endpointIdParamSchema,
  listEndpointsQuerySchema,
  replaceSubscriptionsSchema,
  updateEndpointSchema,
  bulkReplaySchema,
} from '@hookrelay/contracts';
import type { OrganizationRole } from '@hookrelay/database';
import { validate } from '../../middleware/validate.js';
import type { EndpointsController } from './endpoints.controller.js';

type Middleware = ReturnType<
  typeof import('../../middleware/require-membership.js').createRequireMembership
>;

export function createEndpointsRouter(
  controller: EndpointsController,
  authenticateSession: import('express').RequestHandler,
  requireMembership: Middleware,
): Router {
  const router = Router();
  const requireRole = (role: OrganizationRole) => requireMembership(role);

  router.use(authenticateSession);

  router.post(
    '/',
    requireRole('DEVELOPER'),
    validate({ body: createEndpointSchema }),
    controller.create,
  );

  router.get(
    '/',
    requireRole('VIEWER'),
    validate({ query: listEndpointsQuerySchema }),
    controller.list,
  );

  router.get(
    '/:endpointId',
    requireRole('VIEWER'),
    validate({ params: endpointIdParamSchema }),
    controller.getById,
  );

  router.patch(
    '/:endpointId',
    requireRole('DEVELOPER'),
    validate({ params: endpointIdParamSchema, body: updateEndpointSchema }),
    controller.update,
  );

  router.delete(
    '/:endpointId',
    requireRole('DEVELOPER'),
    validate({ params: endpointIdParamSchema }),
    controller.disable,
  );

  router.put(
    '/:endpointId/subscriptions',
    requireRole('DEVELOPER'),
    validate({ params: endpointIdParamSchema, body: replaceSubscriptionsSchema }),
    controller.replaceSubscriptions,
  );

  router.post(
    '/:endpointId/rotate-secret',
    requireRole('ADMIN'),
    validate({ params: endpointIdParamSchema }),
    controller.rotateSecret,
  );

  router.post(
    '/:endpointId/replay-failed',
    requireRole('DEVELOPER'),
    validate({ params: endpointIdParamSchema, body: bulkReplaySchema }),
    controller.replayFailed,
  );

  return router;
}

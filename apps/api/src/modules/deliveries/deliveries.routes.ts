import { Router, type RequestHandler } from 'express';
import { deliveryIdParamSchema, deliveryListQuerySchema } from '@hookrelay/contracts';
import { validate } from '../../middleware/validate.js';
import type { DeliveriesController } from './deliveries.controller.js';

type RequireMembership = ReturnType<
  typeof import('../../middleware/require-membership.js').createRequireMembership
>;

export function createDeliveriesRouter(
  controller: DeliveriesController,
  authenticateSession: RequestHandler,
  requireMembership: RequireMembership,
): Router {
  const router = Router();
  const viewer = requireMembership('VIEWER');
  const developer = requireMembership('DEVELOPER');
  router.get(
    '/deliveries',
    authenticateSession,
    viewer,
    validate({ query: deliveryListQuerySchema }),
    controller.list,
  );
  router.get(
    '/deliveries/:deliveryId',
    authenticateSession,
    viewer,
    validate({ params: deliveryIdParamSchema }),
    controller.getById,
  );
  router.get(
    '/deliveries/:deliveryId/attempts',
    authenticateSession,
    viewer,
    validate({ params: deliveryIdParamSchema }),
    controller.attempts,
  );
  router.post(
    '/deliveries/:deliveryId/replay',
    authenticateSession,
    developer,
    validate({ params: deliveryIdParamSchema }),
    controller.replay,
  );
  router.post(
    '/deliveries/:deliveryId/cancel',
    authenticateSession,
    developer,
    validate({ params: deliveryIdParamSchema }),
    controller.cancel,
  );
  return router;
}

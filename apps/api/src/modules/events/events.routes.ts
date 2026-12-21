import { Router, type RequestHandler } from 'express';
import { ingestEventSchema, listEventsQuerySchema, z } from '@hookrelay/contracts';
import { validate } from '../../middleware/validate.js';
import type { EventsController } from './events.controller.js';

const eventIdParamSchema = z.object({ eventId: z.string().regex(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/) });
export function createEventsRouter(
  controller: EventsController,
  authenticateApiKey: RequestHandler,
  authenticateSession: RequestHandler,
  requireMembership: ReturnType<
    typeof import('../../middleware/require-membership.js').createRequireMembership
  >,
  ingestRateLimiter: RequestHandler,
): Router {
  const router = Router();
  router.post(
    '/events',
    authenticateApiKey,
    ingestRateLimiter,
    validate({ body: ingestEventSchema }),
    controller.ingest,
  );
  router.get(
    '/events',
    authenticateSession,
    requireMembership('VIEWER'),
    validate({ query: listEventsQuerySchema }),
    controller.list,
  );
  router.get(
    '/events/:eventId',
    authenticateSession,
    requireMembership('VIEWER'),
    validate({ params: eventIdParamSchema }),
    controller.getById,
  );
  return router;
}

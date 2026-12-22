import { Router, type RequestHandler } from 'express';
import {
  analyticsOverviewQuerySchema,
  analyticsTimeseriesQuerySchema,
} from '@hookrelay/contracts';
import { validate } from '../../middleware/validate.js';
import type { AnalyticsController } from './analytics.controller.js';

type RequireMembership = ReturnType<
  typeof import('../../middleware/require-membership.js').createRequireMembership
>;

export function createAnalyticsRouter(
  controller: AnalyticsController,
  authenticateSession: RequestHandler,
  requireMembership: RequireMembership,
): Router {
  const router = Router();
  const viewer = requireMembership('VIEWER');
  router.get(
    '/analytics/overview',
    authenticateSession,
    viewer,
    validate({ query: analyticsOverviewQuerySchema }),
    controller.overview,
  );
  router.get(
    '/analytics/timeseries',
    authenticateSession,
    viewer,
    validate({ query: analyticsTimeseriesQuerySchema }),
    controller.timeseries,
  );
  return router;
}

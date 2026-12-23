import { lookup } from 'node:dns/promises';
import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import type { Env } from '@hookrelay/config';
import type { DnsResolver } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';
import {
  createMetricsMiddleware,
  metricsHandler,
  requestIdMiddleware,
  type Logger,
} from '@hookrelay/observability';
import { AppError } from './errors/app-error.js';
import { createHealthRouter, type HealthChecker } from './health/health.route.js';
import { createAuthenticateSession } from './middleware/authenticate-session.js';
import { createCsrfCheck } from './middleware/csrf.js';
import { createErrorHandler } from './middleware/error-handler.js';
import { createAuthRateLimiter } from './middleware/rate-limit-auth.js';
import { createAuthenticateApiKey } from './middleware/authenticate-api-key.js';
import { createIngestRateLimiter } from './middleware/rate-limit-ingest.js';
import { createRequireMembership } from './middleware/require-membership.js';
import { ApiKeysController } from './modules/api-keys/api-keys.controller.js';
import { createApiKeysRouter } from './modules/api-keys/api-keys.routes.js';
import { ApiKeysService } from './modules/api-keys/api-keys.service.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { EndpointsController } from './modules/endpoints/endpoints.controller.js';
import { createEndpointsRouter } from './modules/endpoints/endpoints.routes.js';
import { EndpointsService } from './modules/endpoints/endpoints.service.js';
import { DeliveriesController } from './modules/deliveries/deliveries.controller.js';
import { createDeliveriesRouter } from './modules/deliveries/deliveries.routes.js';
import { DeliveriesService } from './modules/deliveries/deliveries.service.js';
import { EventsController } from './modules/events/events.controller.js';
import { createEventsRouter } from './modules/events/events.routes.js';
import { EventsService } from './modules/events/events.service.js';
import { OrganizationsController } from './modules/organizations/organizations.controller.js';
import { createOrganizationsRouter } from './modules/organizations/organizations.routes.js';
import { OrganizationsService } from './modules/organizations/organizations.service.js';
import { AnalyticsController } from './modules/analytics/analytics.controller.js';
import { createAnalyticsRouter } from './modules/analytics/analytics.routes.js';
import { AnalyticsService } from './modules/analytics/analytics.service.js';

export interface AppDeps {
  env: Env;
  logger: Logger;
  prisma: PrismaClient;
  redis: Redis;
  healthChecker: HealthChecker;
  resolveDns?: DnsResolver;
}

const defaultDnsResolver: DnsResolver = async (hostname: string) => {
  const results = await lookup(hostname, { all: true });
  return results.map((entry) => entry.address);
};

/**
 * Creates and configures the Express application without starting an HTTP server.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    cors({
      origin: deps.env.DASHBOARD_ORIGIN,
      credentials: true,
    }),
  );
  app.use(requestIdMiddleware);
  app.use(createMetricsMiddleware());
  app.use(express.json({ limit: deps.env.MAX_EVENT_BYTES + 64 * 1024 }));

  app.use(createHealthRouter(deps.healthChecker));
  app.get('/metrics', metricsHandler);

  const authenticateSession = createAuthenticateSession(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma, deps.env);
  const csrfCheck = createCsrfCheck(deps.env);
  const authRateLimiter = createAuthRateLimiter({ redis: deps.redis });
  const authenticateApiKey = createAuthenticateApiKey(deps.prisma, deps.env);
  const eventsController = new EventsController(new EventsService(deps.prisma, deps.env));
  const ingestRateLimiter = createIngestRateLimiter(deps.redis, deps.env, deps.logger);

  const authController = new AuthController(new AuthService(deps.prisma, deps.env), deps.env);
  const organizationsController = new OrganizationsController(
    new OrganizationsService(deps.prisma),
  );
  const apiKeysController = new ApiKeysController(new ApiKeysService(deps.prisma, deps.env));
  const deliveriesService = new DeliveriesService(deps.prisma, {
    defaultMaxAttempts: deps.env.DEFAULT_MAX_ATTEMPTS,
  });
  const endpointsController = new EndpointsController(
    new EndpointsService(deps.prisma, deps.env, deps.resolveDns ?? defaultDnsResolver),
    deliveriesService,
  );
  const deliveriesController = new DeliveriesController(deliveriesService);
  const analyticsController = new AnalyticsController(new AnalyticsService(deps.prisma));

  app.use('/api/v1', createAuthRouter(authController, authenticateSession, authRateLimiter));
  app.use(
    '/api/v1',
    createEventsRouter(
      eventsController,
      authenticateApiKey,
      authenticateSession,
      requireMembership,
      ingestRateLimiter,
    ),
  );
  app.use(
    '/api/v1',
    createDeliveriesRouter(deliveriesController, authenticateSession, requireMembership),
  );
  app.use(
    '/api/v1',
    createOrganizationsRouter(
      organizationsController,
      authenticateSession,
      requireMembership,
      csrfCheck,
    ),
  );
  app.use('/api/v1', createAnalyticsRouter(analyticsController, authenticateSession, requireMembership));
  app.use(
    '/api/v1/api-keys',
    createApiKeysRouter(apiKeysController, authenticateSession, requireMembership),
  );
  app.use(
    '/api/v1/endpoints',
    createEndpointsRouter(endpointsController, authenticateSession, requireMembership),
  );
  app.use((_req, _res, next) => {
    next(new AppError('NOT_FOUND', 404, 'Route not found'));
  });

  app.use(createErrorHandler(deps.logger));

  return app;
}

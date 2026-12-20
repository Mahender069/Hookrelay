import { lookup } from 'node:dns/promises';
import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import type { Env } from '@hookrelay/config';
import type { DnsResolver } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';
import { requestIdMiddleware, type Logger } from '@hookrelay/observability';
import { AppError } from './errors/app-error.js';
import { createHealthRouter, type HealthChecker } from './health/health.route.js';
import { createAuthenticateSession } from './middleware/authenticate-session.js';
import { createErrorHandler } from './middleware/error-handler.js';
import { createRequireMembership } from './middleware/require-membership.js';
import { EndpointsController } from './modules/endpoints/endpoints.controller.js';
import { createEndpointsRouter } from './modules/endpoints/endpoints.routes.js';
import { EndpointsService } from './modules/endpoints/endpoints.service.js';

export interface AppDeps {
  env: Env;
  logger: Logger;
  prisma: PrismaClient;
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
  app.use(express.json({ limit: '64kb' }));

  app.use(createHealthRouter(deps.healthChecker));

  const authenticateSession = createAuthenticateSession(deps.prisma, deps.env);
  const requireMembership = createRequireMembership(deps.prisma, deps.env);
  const endpointsService = new EndpointsService(
    deps.prisma,
    deps.env,
    deps.resolveDns ?? defaultDnsResolver,
  );
  const endpointsController = new EndpointsController(endpointsService);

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

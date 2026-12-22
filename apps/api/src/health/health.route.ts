import { Router } from 'express';

export type DependencyStatus = 'ok' | 'error';

export interface HealthChecker {
  checkDb: () => Promise<boolean>;
  checkRedis: () => Promise<boolean>;
  checkRabbitmq: () => Promise<boolean>;
}

/**
 * Creates the /health route checking PostgreSQL, Redis, and RabbitMQ connectivity.
 */
export function createHealthRouter(checker: HealthChecker): Router {
  const router = Router();

  const readiness = async (_req: import('express').Request, res: import('express').Response) => {
    const [dbOk, redisOk, rabbitmqOk] = await Promise.all([
      checker.checkDb().catch(() => false),
      checker.checkRedis().catch(() => false),
      checker.checkRabbitmq().catch(() => false),
    ]);

    const checks: Record<'db' | 'redis' | 'rabbitmq', DependencyStatus> = {
      db: dbOk ? 'ok' : 'error',
      redis: redisOk ? 'ok' : 'error',
      rabbitmq: rabbitmqOk ? 'ok' : 'error',
    };

    const allHealthy = dbOk && redisOk && rabbitmqOk;
    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 'ok' : 'degraded',
      checks,
    });
  };

  router.get('/health', readiness);
  router.get('/ready', readiness);

  return router;
}

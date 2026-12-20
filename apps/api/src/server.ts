import { Redis } from 'ioredis';
import { loadEnv } from '@hookrelay/config';
import { createPrismaClient } from '@hookrelay/database';
import { createLogger } from '@hookrelay/observability';
import { createApp } from './app.js';
import { createHealthChecker } from './health/health-checker.js';

const env = loadEnv();
const logger = createLogger({ level: env.LOG_LEVEL, name: 'api' });
const prisma = createPrismaClient(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });

const app = createApp({
  env,
  logger,
  prisma,
  redis,
  healthChecker: createHealthChecker({
    prisma,
    redis,
    rabbitmqUrl: env.RABBITMQ_URL,
  }),
});

const server = app.listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT }, 'api listening');
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down api');
  server.close(async () => {
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
    process.exit(0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

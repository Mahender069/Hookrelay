import { Redis } from 'ioredis';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { createHealthChecker } from '../../apps/api/src/health/health-checker.js';
import { resetDb, testPrisma } from './helpers/db.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL:
    process.env.DATABASE_URL_TEST ??
    'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  RABBITMQ_URL: process.env.RABBITMQ_URL ?? 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: 'dGVzdC1lbmNyeXB0aW9uLWtleS0zMi1ieXRlcy0xMjM=',
});

describe('GET /health (integration)', () => {
  const redis = new Redis(testEnv.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });

  beforeEach(resetDb);

  afterAll(async () => {
    await Promise.allSettled([testPrisma.$disconnect(), redis.quit()]);
  });

  it('reports ok for Postgres, Redis, and RabbitMQ', async () => {
    const app = createApp({
      env: testEnv,
      logger: createLogger({ level: 'silent' }),
      prisma: testPrisma,
      redis,
      healthChecker: createHealthChecker({
        prisma: testPrisma,
        redis,
        rabbitmqUrl: testEnv.RABBITMQ_URL,
      }),
    });

    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      checks: { db: 'ok', redis: 'ok', rabbitmq: 'ok' },
    });
  });
});

import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import type { DnsResolver } from '@hookrelay/core';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { createOrgWithUser } from './helpers/factories.js';

const env = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL:
    process.env.DATABASE_URL_TEST ??
    'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  RABBITMQ_URL: process.env.RABBITMQ_URL ?? 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  SSRF_ALLOW_PRIVATE: 'false',
});

const resolver: DnsResolver = async (hostname) => {
  if (hostname === 'dual.example.com') return ['93.184.216.34', '10.0.0.5'];
  if (hostname === 'rebind.example.com') return ['10.0.0.42'];
  return ['93.184.216.34'];
};

function makeApp() {
  return createApp({
    env,
    logger: createLogger({ level: 'silent' }),
    prisma: testPrisma,
    redis: {} as Redis,
    healthChecker: {
      checkDb: async () => true,
      checkRedis: async () => true,
      checkRabbitmq: async () => true,
    },
    resolveDns: resolver,
  });
}

describe('SSRF defenses (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => testPrisma.$disconnect());

  it.each([
    'http://hooks.example.com/insecure',
    'https://127.0.0.1/hook',
    'https://2130706433/hook',
    'https://0177.0.0.1/hook',
    'https://0x7f.1/hook',
    'https://[::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://[fd00:ec2::254]/latest/meta-data',
    'https://dual.example.com/hook',
    'https://rebind.example.com/hook',
  ])('rejects unsafe destination %s at registration', async (url) => {
    const app = makeApp();
    const actor = await createOrgWithUser({ role: 'DEVELOPER' });
    const response = await request(app)
      .post('/api/v1/endpoints')
      .set(actor.headers)
      .send({ name: 'Unsafe destination', url, subscriptions: ['security.test'] });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('ENDPOINT_URL_REJECTED');
  });
});

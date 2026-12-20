import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { addMemberToOrg, createOrgWithUser } from './helpers/factories.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL:
    process.env.DATABASE_URL_TEST ??
    'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  RABBITMQ_URL: process.env.RABBITMQ_URL ?? 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
});

function makeApp() {
  return createApp({
    env: testEnv,
    logger: createLogger({ level: 'silent' }),
    prisma: testPrisma,
    redis: {} as Redis,
    healthChecker: {
      checkDb: async () => true,
      checkRedis: async () => true,
      checkRabbitmq: async () => true,
    },
    resolveDns: async () => ['93.184.216.34'],
  });
}

describe('Tenant isolation across Phase 1 & 2 routes', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('returns 404 when Org B accesses Org A members, api-keys, or endpoints', async () => {
    const app = makeApp();
    const orgA = await createOrgWithUser({ role: 'OWNER' });
    const orgB = await createOrgWithUser({ role: 'OWNER' });
    await addMemberToOrg(orgA.organizationId, 'DEVELOPER');

    const membersRes = await request(app).get('/api/v1/members').set(orgA.headers);
    const orgADevMember = (membersRes.body.data as { id: string; role: string }[]).find(
      (m) => m.role === 'DEVELOPER',
    )!;

    const keyRes = await request(app)
      .post('/api/v1/api-keys')
      .set(orgA.headers)
      .send({ name: 'Org A Key' });
    const orgAKeyId = keyRes.body.data.id as string;

    const endpointRes = await request(app)
      .post('/api/v1/endpoints')
      .set(orgA.headers)
      .send({
        name: 'Org A Hook',
        url: 'https://hooks.example.com/a',
        subscriptions: ['payment.succeeded'],
      });
    const orgAEndpointId = endpointRes.body.data.id as string;

    // Org B tries to mutate/read Org A resources
    expect(
      (
        await request(app)
          .patch(`/api/v1/members/${orgADevMember.id}`)
          .set(orgB.headers)
          .send({ role: 'VIEWER' })
      ).status,
    ).toBe(404);
    expect(
      (await request(app).delete(`/api/v1/members/${orgADevMember.id}`).set(orgB.headers)).status,
    ).toBe(404);
    expect(
      (await request(app).delete(`/api/v1/api-keys/${orgAKeyId}`).set(orgB.headers)).status,
    ).toBe(404);
    expect(
      (await request(app).get(`/api/v1/endpoints/${orgAEndpointId}`).set(orgB.headers)).status,
    ).toBe(404);
  });
});

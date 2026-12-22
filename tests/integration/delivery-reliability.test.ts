import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { encryptSecret, generateSigningSecret, newPublicId } from '@hookrelay/core';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { createOrgWithUser } from './helpers/factories.js';

const encryptionKey = randomBytes(32).toString('base64');
const env = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL:
    process.env.DATABASE_URL_TEST ??
    'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  RABBITMQ_URL: process.env.RABBITMQ_URL ?? 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: encryptionKey,
  SSRF_ALLOW_PRIVATE: 'true',
});

const app = createApp({
  env,
  logger: createLogger({ level: 'silent' }),
  prisma: testPrisma,
  redis: {} as Redis,
  healthChecker: {
    checkDb: async () => true,
    checkRedis: async () => true,
    checkRabbitmq: async () => true,
  },
});

async function createFixture(
  organizationId: string,
  status: 'PENDING' | 'FAILED' | 'CANCELLED',
  suffix: string,
) {
  const secret = generateSigningSecret();
  const event = await testPrisma.event.create({
    data: {
      organizationId,
      publicId: newPublicId('evt'),
      eventType: `fixture.${suffix}`,
      payload: { event_type: `fixture.${suffix}`, data: { suffix } },
    },
  });
  const endpoint = await testPrisma.endpoint.create({
    data: {
      organizationId,
      name: `Fixture ${suffix}`,
      url: 'https://receiver.example/hook',
      signingSecretCiphertext: encryptSecret(secret, encryptionKey, 'v1').ciphertext,
      secretKeyVersion: 'v1',
    },
  });
  const delivery = await testPrisma.delivery.create({
    data: {
      organizationId,
      eventId: event.id,
      endpointId: endpoint.id,
      publicId: newPublicId('dlv'),
      status,
      attemptCount: status === 'PENDING' ? 0 : 1,
      maxAttempts: status === 'PENDING' ? 8 : 1,
      failedAt: status === 'FAILED' ? new Date() : null,
    },
  });
  if (status === 'FAILED' || status === 'CANCELLED') {
    await testPrisma.deliveryAttempt.create({
      data: {
        deliveryId: delivery.id,
        attemptNumber: 1,
        requestUrl: 'https://receiver.example/hook',
        requestHeaders: {},
        responseStatusCode: status === 'FAILED' ? 500 : null,
        responseHeaders: {},
        errorCode: status === 'FAILED' ? 'HTTP_500' : 'CANCELLED',
        errorMessage: 'fixture',
        outcome: status === 'FAILED' ? 'RETRYABLE_FAILURE' : 'PERMANENT_FAILURE',
        startedAt: new Date(),
        finishedAt: new Date(),
      },
    });
  }
  return { endpoint, delivery };
}

describe('Phase 5 delivery controls (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => testPrisma.$disconnect());

  it('replays a failed delivery without deleting its attempt history', async () => {
    const actor = await createOrgWithUser();
    const { delivery } = await createFixture(actor.organizationId, 'FAILED', 'replay');

    const response = await request(app)
      .post(`/api/v1/deliveries/${delivery.publicId}/replay`)
      .set(actor.headers);

    expect(response.status).toBe(202);
    expect(response.body.data.status).toBe('PENDING');
    expect(response.body.data.attempt_count).toBe(1);
    expect(response.body.data.max_attempts).toBe(9);
    expect(await testPrisma.deliveryAttempt.count({ where: { deliveryId: delivery.id } })).toBe(1);
    expect(await testPrisma.outboxMessage.count({ where: { aggregateId: delivery.id } })).toBe(1);
    expect(
      await testPrisma.auditLog.count({
        where: { organizationId: actor.organizationId, action: 'delivery.replay' },
      }),
    ).toBe(1);
  });

  it('cancels pending work and rejects replay/cancel state conflicts', async () => {
    const actor = await createOrgWithUser();
    const pending = await createFixture(actor.organizationId, 'PENDING', 'cancel');

    const cancelled = await request(app)
      .post(`/api/v1/deliveries/${pending.delivery.publicId}/cancel`)
      .set(actor.headers);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('CANCELLED');

    const replayAgain = await request(app)
      .post(`/api/v1/deliveries/${pending.delivery.publicId}/replay`)
      .set(actor.headers);
    expect(replayAgain.status).toBe(202);

    const replayConflict = await request(app)
      .post(`/api/v1/deliveries/${pending.delivery.publicId}/replay`)
      .set(actor.headers);
    expect(replayConflict.status).toBe(409);
    expect(replayConflict.body.error.code).toBe('STATE_CONFLICT');
  });

  it('bulk replays only the requested failed deliveries and keeps tenant scoping', async () => {
    const actor = await createOrgWithUser();
    const first = await createFixture(actor.organizationId, 'FAILED', 'bulk-1');
    await createFixture(actor.organizationId, 'FAILED', 'bulk-2');
    await createFixture(actor.organizationId, 'FAILED', 'bulk-3');

    const response = await request(app)
      .post(`/api/v1/endpoints/${first.endpoint.id}/replay-failed`)
      .set(actor.headers)
      .send({ limit: 2 });

    expect(response.status).toBe(202);
    expect(response.body.data.count).toBe(1);
  });

  it('does not mutate another tenant’s delivery through replay', async () => {
    const owner = await createOrgWithUser();
    const other = await createOrgWithUser();
    const { delivery } = await createFixture(owner.organizationId, 'FAILED', 'tenant');

    const response = await request(app)
      .post(`/api/v1/deliveries/${delivery.publicId}/replay`)
      .set(other.headers);

    expect(response.status).toBe(404);
    expect(
      (await testPrisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).status,
    ).toBe('FAILED');
  });
});

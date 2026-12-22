import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { encryptSecret, generateSigningSecret, newPublicId } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';
import { createApp } from '../../apps/api/src/app.js';
import { createLogger } from '@hookrelay/observability';
import { DeliveryService } from '../../apps/worker/src/services/delivery.service.js';
import { runDueRetryOnce } from '../../apps/worker/src/services/scheduler.service.js';
import { createReceiverSim } from '../../tools/receiver-sim/src/app.js';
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
const integrationPrisma: PrismaClient = testPrisma;

async function startReceiver(secret: string) {
  const receiver = createReceiverSim(secret);
  const server = await new Promise<Server>((resolve) => {
    const listening = receiver.app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Receiver did not bind TCP');
  return { receiver, server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function createDelivery(
  organizationId: string,
  url: string,
  options: { maxAttempts?: number; timeoutMs?: number } = {},
) {
  const secret = generateSigningSecret();
  const event = await testPrisma.event.create({
    data: {
      organizationId,
      publicId: newPublicId('evt'),
      eventType: 'delivery.test',
      payload: { event_type: 'delivery.test', data: { value: 1 } },
    },
  });
  const endpoint = await testPrisma.endpoint.create({
    data: {
      organizationId,
      name: 'Retry receiver',
      url,
      timeoutMs: options.timeoutMs ?? 5_000,
      signingSecretCiphertext: encryptSecret(secret, encryptionKey, 'v1').ciphertext,
      secretKeyVersion: 'v1',
    },
  });
  return testPrisma.delivery.create({
    data: {
      organizationId,
      eventId: event.id,
      endpointId: endpoint.id,
      publicId: newPublicId('dlv'),
      maxAttempts: options.maxAttempts ?? 8,
    },
  });
}

async function makeDue(deliveryId: string): Promise<void> {
  await testPrisma.delivery.update({
    where: { id: deliveryId },
    data: { nextAttemptAt: new Date(Date.now() - 1_000) },
  });
  await runDueRetryOnce(integrationPrisma, {
    batchSize: 10,
    pendingSweepAfterSecs: 300,
    retryBaseDelayMs: 5_000,
    retryMaxDelayMs: 60_000,
  });
}

describe('retry delivery behavior (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => testPrisma.$disconnect());

  it('retries a flaky receiver and eventually succeeds with append-only attempts', async () => {
    const actor = await createOrgWithUser();
    const secret = generateSigningSecret();
    const running = await startReceiver(secret);
    try {
      const delivery = await createDelivery(
        actor.organizationId,
        `${running.baseUrl}/flaky?failFirst=2`,
        { maxAttempts: 4 },
      );
      const service = new DeliveryService(
        integrationPrisma,
        env,
        'retry-test-worker',
        undefined,
        { now: () => new Date() },
        () => 1,
      );
      await service.process(delivery.id);
      await makeDue(delivery.id);
      await service.process(delivery.id);
      await makeDue(delivery.id);
      await service.process(delivery.id);

      const updated = await testPrisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
      const attempts = await testPrisma.deliveryAttempt.findMany({
        where: { deliveryId: delivery.id },
        orderBy: { attemptNumber: 'asc' },
      });
      expect(updated.status).toBe('SUCCEEDED');
      expect(attempts.map((attempt) => attempt.attemptNumber)).toEqual([1, 2, 3]);
      expect(attempts.map((attempt) => attempt.responseStatusCode)).toEqual([500, 500, 200]);
      expect(running.receiver.received).toHaveLength(3);
    } finally {
      await new Promise<void>((resolve) => running.server.close(() => resolve()));
    }
  });

  it('exhausts an always-failing receiver, then replays with monotonic attempt numbers', async () => {
    const actor = await createOrgWithUser();
    const secret = generateSigningSecret();
    const running = await startReceiver(secret);
    try {
      const delivery = await createDelivery(actor.organizationId, `${running.baseUrl}/status/500`, {
        maxAttempts: 2,
      });
      const service = new DeliveryService(integrationPrisma, env, 'retry-test-worker', undefined, {
        now: () => new Date(),
      });
      await service.process(delivery.id);
      await makeDue(delivery.id);
      await service.process(delivery.id);
      expect(
        (await testPrisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).status,
      ).toBe('FAILED');

      const app = createApp({
        env,
        logger: createLogger({ level: 'silent' }),
        prisma: testPrisma,
        redis: {} as never,
        healthChecker: {
          checkDb: async () => true,
          checkRedis: async () => true,
          checkRabbitmq: async () => true,
        },
      });
      const replay = await request(app)
        .post(`/api/v1/deliveries/${delivery.publicId}/replay`)
        .set(actor.headers);
      expect(replay.status).toBe(202);
      await service.process(delivery.id);
      const attempts = await testPrisma.deliveryAttempt.findMany({
        where: { deliveryId: delivery.id },
        orderBy: { attemptNumber: 'asc' },
      });
      expect(attempts.map((attempt) => attempt.attemptNumber)).toEqual([1, 2, 3]);
    } finally {
      await new Promise<void>((resolve) => running.server.close(() => resolve()));
    }
  });

  it('uses Retry-After for 429 and maps a slow receiver to TIMEOUT', async () => {
    const actor = await createOrgWithUser();
    const secret = generateSigningSecret();
    const running = await startReceiver(secret);
    try {
      const limited = await createDelivery(
        actor.organizationId,
        `${running.baseUrl}/status/429?retryAfter=3`,
      );
      const service = new DeliveryService(integrationPrisma, env, 'retry-test-worker', undefined, {
        now: () => new Date(),
      });
      const before = Date.now();
      await service.process(limited.id);
      const limitedRow = await testPrisma.delivery.findUniqueOrThrow({ where: { id: limited.id } });
      expect(limitedRow.status).toBe('RETRY_WAIT');
      expect(limitedRow.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(before + 2_900);

      const slow = await createDelivery(actor.organizationId, `${running.baseUrl}/slow?ms=2000`, {
        timeoutMs: 1_000,
      });
      await service.process(slow.id);
      const timeoutAttempt = await testPrisma.deliveryAttempt.findFirstOrThrow({
        where: { deliveryId: slow.id },
      });
      expect(timeoutAttempt.errorCode).toBe('TIMEOUT');
      expect(timeoutAttempt.outcome).toBe('RETRYABLE_FAILURE');
    } finally {
      await new Promise<void>((resolve) => running.server.close(() => resolve()));
    }
  }, 15_000);
});

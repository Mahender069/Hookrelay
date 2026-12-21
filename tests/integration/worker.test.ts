import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { encryptSecret, generateSigningSecret, newPublicId } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { handleDeliveryMessage } from '../../apps/worker/src/consumer-handler.js';
import {
  DELIVERY_EXCHANGE,
  DELIVERY_QUEUE,
  DELIVERY_ROUTING_KEY,
  assertDeliveryTopology,
} from '../../apps/worker/src/queues/topology.js';
import { connectRabbit } from '../../apps/worker/src/queues/connection.js';
import { DeliveryService } from '../../apps/worker/src/services/delivery.service.js';
import { publishOutboxBatch } from '../../apps/worker/src/services/outbox.service.js';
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

describe('Phase 4 queue and first delivery (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('confirms the outbox publish, signs an HTTP delivery, persists its attempt before ack, and exposes read APIs', async () => {
    const org = await createOrgWithUser();
    const signingSecret = generateSigningSecret();
    const receiver = createReceiverSim(signingSecret);
    const server = await new Promise<Server>((resolve) => {
      const listening = receiver.app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('Receiver did not bind TCP');

    const event = await testPrisma.event.create({
      data: {
        organizationId: org.organizationId,
        publicId: newPublicId('evt'),
        eventType: 'payment.succeeded',
        payload: { event_type: 'payment.succeeded', data: { payment_id: 'p_1', amount: 250 } },
      },
    });
    const endpoint = await testPrisma.endpoint.create({
      data: {
        organizationId: org.organizationId,
        name: 'Receiver simulator',
        url: `http://127.0.0.1:${address.port}/ok`,
        signingSecretCiphertext: encryptSecret(signingSecret, encryptionKey, 'v1').ciphertext,
        secretKeyVersion: 'v1',
        subscriptions: { create: [{ eventType: event.eventType }] },
      },
    });
    const delivery = await testPrisma.delivery.create({
      data: {
        organizationId: org.organizationId,
        eventId: event.id,
        endpointId: endpoint.id,
        publicId: newPublicId('dlv'),
      },
    });
    const outbox = await testPrisma.outboxMessage.create({
      data: {
        organizationId: org.organizationId,
        aggregateType: 'DELIVERY',
        aggregateId: delivery.id,
        messageType: 'DELIVERY_REQUESTED',
        payload: { delivery_id: delivery.id },
      },
    });

    const connection = await connectRabbit(env.RABBITMQ_URL);
    const channel = await connection.createConfirmChannel();
    try {
      await assertDeliveryTopology(channel);
      await channel.purgeQueue(DELIVERY_QUEUE);

      // Simulate a publisher crash after the broker confirm but before published_at is written.
      const oldMessage = {
        message_id: outbox.id,
        message_type: 'DELIVERY_REQUESTED',
        delivery_id: delivery.id,
        created_at: outbox.createdAt.toISOString(),
      };
      channel.publish(
        DELIVERY_EXCHANGE,
        DELIVERY_ROUTING_KEY,
        Buffer.from(JSON.stringify(oldMessage)),
        { persistent: true, messageId: outbox.id, contentType: 'application/json' },
      );
      await channel.waitForConfirms();
      await testPrisma.outboxMessage.update({
        where: { id: outbox.id },
        data: {
          lockedAt: new Date(Date.now() - env.OUTBOX_CLAIM_TTL_MS * 2),
          lockToken: randomUUID(),
          publishAttempts: 1,
        },
      });
      expect(await publishOutboxBatch(integrationPrisma, channel, env)).toBe(1);
      const publishedRow = await testPrisma.outboxMessage.findUniqueOrThrow({
        where: { id: outbox.id },
      });
      expect(publishedRow.publishedAt).not.toBeNull();

      const message = await channel.get(DELIVERY_QUEUE, { noAck: false });
      expect(message).not.toBe(false);
      if (message === false) throw new Error('Expected a confirmed delivery message');
      const value = JSON.parse(message.content.toString('utf8')) as {
        delivery_id: string;
        message_id: string;
      };
      expect(value.delivery_id).toBe(delivery.id);
      const duplicate = await channel.get(DELIVERY_QUEUE, { noAck: false });
      expect(duplicate).not.toBe(false);
      if (duplicate === false) throw new Error('Expected the republished duplicate message');

      const service = new DeliveryService(integrationPrisma, env, 'test-worker');
      let attemptCountAtAck: Promise<number> | undefined;
      let handlerError: unknown;
      await handleDeliveryMessage(
        message,
        {
          ack: () => {
            attemptCountAtAck = testPrisma.deliveryAttempt.count({
              where: { deliveryId: delivery.id },
            });
          },
          nack: (_msg, _all, requeue) => {
            handlerError = new Error(`Unexpected nack; requeue=${requeue}`);
          },
        },
        (deliveryId) => service.process(deliveryId),
        (error) => {
          handlerError = error;
        },
      );
      expect(handlerError).toBeUndefined();
      expect(await attemptCountAtAck).toBe(1);
      channel.ack(message);
      await handleDeliveryMessage(
        duplicate,
        {
          ack: () => undefined,
          nack: () => {
            handlerError = new Error('Duplicate was nacked');
          },
        },
        (deliveryId) => service.process(deliveryId),
        (error) => {
          handlerError = error;
        },
      );
      expect(handlerError).toBeUndefined();
      channel.ack(duplicate);

      const dbDelivery = await testPrisma.delivery.findUniqueOrThrow({
        where: { id: delivery.id },
      });
      expect(dbDelivery.status).toBe('SUCCEEDED');
      const attempts = await testPrisma.deliveryAttempt.findMany({
        where: { deliveryId: delivery.id },
      });
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.outcome).toBe('SUCCEEDED');
      expect(attempts[0]?.requestHeaders).not.toHaveProperty('x-hookrelay-signature');
      expect(receiver.received[0]?.signature_valid).toBe(true);
      expect(receiver.received[0]?.event_id).toBe(event.publicId);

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
      const list = await request(app).get('/api/v1/deliveries').set(org.headers);
      expect(list.status).toBe(200);
      expect(list.body.data[0].id).toBe(delivery.publicId);
      const detail = await request(app)
        .get(`/api/v1/deliveries/${delivery.publicId}`)
        .set(org.headers);
      expect(detail.status).toBe(200);
      expect(detail.body.data.status).toBe('SUCCEEDED');
      const timeline = await request(app)
        .get(`/api/v1/deliveries/${delivery.publicId}/attempts`)
        .set(org.headers);
      expect(timeline.status).toBe(200);
      expect(timeline.body.data).toHaveLength(1);
      const other = await createOrgWithUser();
      expect(
        (await request(app).get(`/api/v1/deliveries/${delivery.publicId}`).set(other.headers))
          .status,
      ).toBe(404);
    } finally {
      await channel.close();
      await connection.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

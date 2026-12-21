import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { generateApiKey } from '@hookrelay/core';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { createOrgWithUser } from './helpers/factories.js';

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
  MAX_EVENT_BYTES: '1024',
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
  });
}

async function makeApiKey(organizationId: string): Promise<string> {
  const generated = generateApiKey(testEnv.API_KEY_PEPPER);
  await testPrisma.apiKey.create({
    data: {
      organizationId,
      name: 'ingestion test',
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
    },
  });
  return generated.fullKey;
}

async function makeSubscribedEndpoint(organizationId: string, eventType: string, isActive = true) {
  return testPrisma.endpoint.create({
    data: {
      organizationId,
      name: 'test endpoint',
      url: 'https://hooks.example.com/events',
      signingSecretCiphertext: 'ciphertext',
      secretKeyVersion: 'v1',
      isActive,
      subscriptions: { create: [{ eventType }] },
    },
  });
}

describe('/api/v1/events (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('atomically creates an event, matching deliveries and outbox rows; skips inactive endpoints', async () => {
    const app = makeApp();
    const actor = await createOrgWithUser();
    const key = await makeApiKey(actor.organizationId);
    await makeSubscribedEndpoint(actor.organizationId, 'payment.succeeded');
    await makeSubscribedEndpoint(actor.organizationId, 'payment.succeeded', false);
    await makeSubscribedEndpoint(actor.organizationId, 'payment.failed');

    const response = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${key}`)
      .set('Idempotency-Key', 'payment-1')
      .send({ event_type: 'payment.succeeded', data: { amount: 500, id: 'p1' } });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    expect(response.body.event_id).toMatch(/^evt_/);
    expect(await testPrisma.event.count({ where: { organizationId: actor.organizationId } })).toBe(
      1,
    );
    const deliveries = await testPrisma.delivery.findMany({
      where: { organizationId: actor.organizationId },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.status).toBe('PENDING');
    expect(
      await testPrisma.outboxMessage.count({ where: { organizationId: actor.organizationId } }),
    ).toBe(1);
    expect(
      await testPrisma.idempotencyKey.count({ where: { organizationId: actor.organizationId } }),
    ).toBe(1);
  });

  it('returns original event for sequential and concurrent same-key same-body requests', async () => {
    const app = makeApp();
    const actor = await createOrgWithUser();
    const key = await makeApiKey(actor.organizationId);
    const send = () =>
      request(app)
        .post('/api/v1/events')
        .set('Authorization', `Bearer ${key}`)
        .set('Idempotency-Key', 'same-request')
        .send({ event_type: 'order.created', data: { order_id: 'o1' } });

    const first = await send();
    const sequential = await send();
    const concurrent = await Promise.all([send(), send()]);
    expect(first.status).toBe(202);
    expect([sequential, ...concurrent].map((response) => response.body.event_id)).toEqual([
      first.body.event_id,
      first.body.event_id,
      first.body.event_id,
    ]);
    expect(await testPrisma.event.count({ where: { organizationId: actor.organizationId } })).toBe(
      1,
    );
  });

  it('rolls back the event and deliveries when an outbox write fails', async () => {
    const app = makeApp();
    const actor = await createOrgWithUser();
    const key = await makeApiKey(actor.organizationId);
    await makeSubscribedEndpoint(actor.organizationId, 'order.created');
    await testPrisma.$executeRawUnsafe(
      `CREATE FUNCTION hookrelay_test_reject_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced outbox failure'; END; $$`,
    );
    await testPrisma.$executeRawUnsafe(
      'CREATE TRIGGER hookrelay_test_reject_outbox BEFORE INSERT ON outbox_messages FOR EACH ROW EXECUTE FUNCTION hookrelay_test_reject_outbox()',
    );
    try {
      const response = await request(app)
        .post('/api/v1/events')
        .set('Authorization', `Bearer ${key}`)
        .set('Idempotency-Key', 'rollback-test')
        .send({ event_type: 'order.created', data: { id: 'o1' } });
      expect(response.status).toBe(500);
      expect(
        await testPrisma.event.count({ where: { organizationId: actor.organizationId } }),
      ).toBe(0);
      expect(
        await testPrisma.delivery.count({ where: { organizationId: actor.organizationId } }),
      ).toBe(0);
      expect(
        await testPrisma.idempotencyKey.count({ where: { organizationId: actor.organizationId } }),
      ).toBe(0);
    } finally {
      await testPrisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS hookrelay_test_reject_outbox ON outbox_messages',
      );
      await testPrisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS hookrelay_test_reject_outbox()');
    }
  });

  it('rejects reuse with a different body and rejects oversized event data', async () => {
    const app = makeApp();
    const actor = await createOrgWithUser();
    const key = await makeApiKey(actor.organizationId);
    const first = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${key}`)
      .set('Idempotency-Key', 'changed-body')
      .send({ event_type: 'order.created', data: { id: '1' } });
    const changed = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${key}`)
      .set('Idempotency-Key', 'changed-body')
      .send({ event_type: 'order.created', data: { id: '2' } });
    expect(first.status).toBe(202);
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const oversized = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${key}`)
      .send({ event_type: 'order.created', data: { large: 'x'.repeat(1500) } });
    expect(oversized.status).toBe(413);
    expect(oversized.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns 202 with no deliveries when no active endpoint matches and keeps reads tenant scoped', async () => {
    const app = makeApp();
    const actor = await createOrgWithUser();
    const other = await createOrgWithUser();
    const key = await makeApiKey(actor.organizationId);
    const ingested = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${key}`)
      .send({ event_type: 'unmatched.event', data: {} });
    expect(ingested.status).toBe(202);
    expect(await testPrisma.delivery.count()).toBe(0);
    const own = await request(app).get('/api/v1/events').set(actor.headers);
    expect(own.status).toBe(200);
    expect(own.body.data).toHaveLength(1);
    const foreign = await request(app)
      .get(`/api/v1/events/${ingested.body.event_id}`)
      .set(other.headers);
    expect(foreign.status).toBe(404);
  });
});

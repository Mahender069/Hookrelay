import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { newPublicId } from '@hookrelay/core';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { createOrgWithUser } from './helpers/factories.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: process.env.DATABASE_URL_TEST ?? 'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  RABBITMQ_URL: process.env.RABBITMQ_URL ?? 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  MAX_EVENT_BYTES: '1024',
  DASHBOARD_ORIGIN: 'http://localhost:3000',
});

function makeApp() {
  return createApp({
    env: testEnv,
    logger: createLogger({ level: 'silent' }),
    prisma: testPrisma,
    redis: {} as Redis,
    healthChecker: { checkDb: async () => true, checkRedis: async () => true, checkRabbitmq: async () => true },
  });
}

describe('/api/v1/analytics (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => { await testPrisma.$disconnect(); });

  it('returns tenant-scoped overview metrics and recent failures', async () => {
    const app = makeApp();
    const actor = await createOrgWithUser();
    const other = await createOrgWithUser();
    const from = new Date('2026-12-21T00:00:00.000Z');
    const to = new Date('2026-12-22T00:00:00.000Z');
    const endpoint = await testPrisma.endpoint.create({
      data: { organizationId: actor.organizationId, name: 'primary', url: 'https://hooks.example.com', signingSecretCiphertext: 'cipher', secretKeyVersion: 'v1' },
    });
    const failedEndpoint = await testPrisma.endpoint.create({
      data: { organizationId: actor.organizationId, name: 'secondary', url: 'https://hooks-2.example.com', signingSecretCiphertext: 'cipher', secretKeyVersion: 'v1' },
    });
    const event = await testPrisma.event.create({
      data: { organizationId: actor.organizationId, publicId: newPublicId('evt'), eventType: 'order.created', payload: { event_type: 'order.created', data: { id: '1' } }, createdAt: new Date('2026-12-21T12:00:00.000Z') },
    });
    const succeeded = await testPrisma.delivery.create({
      data: { organizationId: actor.organizationId, eventId: event.id, endpointId: endpoint.id, publicId: newPublicId('dlv'), status: 'SUCCEEDED', createdAt: new Date('2026-12-21T12:01:00.000Z'), succeededAt: new Date('2026-12-21T12:02:00.000Z') },
    });
    const failed = await testPrisma.delivery.create({
      data: { organizationId: actor.organizationId, eventId: event.id, endpointId: failedEndpoint.id, publicId: newPublicId('dlv'), status: 'FAILED', attemptCount: 2, createdAt: new Date('2026-12-21T12:03:00.000Z'), failedAt: new Date('2026-12-21T12:04:00.000Z') },
    });
    await testPrisma.deliveryAttempt.createMany({ data: [
      { deliveryId: succeeded.id, attemptNumber: 1, requestUrl: endpoint.url, requestHeaders: {}, outcome: 'SUCCEEDED', startedAt: new Date('2026-12-21T12:01:00.000Z'), finishedAt: new Date('2026-12-21T12:01:00.200Z'), durationMs: 200, responseStatusCode: 204 },
      { deliveryId: failed.id, attemptNumber: 1, requestUrl: endpoint.url, requestHeaders: {}, outcome: 'RETRYABLE_FAILURE', startedAt: new Date('2026-12-21T12:03:00.000Z'), finishedAt: new Date('2026-12-21T12:03:00.300Z'), durationMs: 300, responseStatusCode: 500, errorCode: 'HTTP_500', errorMessage: 'server error' },
    ] });
    await testPrisma.event.create({ data: { organizationId: other.organizationId, publicId: newPublicId('evt'), eventType: 'other', payload: { data: {} }, createdAt: new Date('2026-12-21T12:00:00.000Z') } });

    const response = await request(app).get('/api/v1/analytics/overview').query({ from: from.toISOString(), to: to.toISOString() }).set(actor.headers);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data).toMatchObject({ events_received: 1, deliveries: { succeeded: 1, failed: 1, pending: 0 }, success_rate: 0.5, avg_delivery_latency_ms: 250, p95_delivery_latency_ms: 300 });
    expect(response.body.data.recent_failures).toEqual([expect.objectContaining({ delivery_id: failed.publicId, event_id: event.publicId, attempt_number: 1, response_status_code: 500, error_code: 'HTTP_500' })]);
    expect((await request(app).get('/api/v1/analytics/overview').query({ from: from.toISOString(), to: to.toISOString() }).set(other.headers)).body.data.events_received).toBe(1);
  });

  it('returns bounded bucketed data and keeps event counts organization-wide when filtering deliveries', async () => {
    const app = makeApp();
    const actor = await createOrgWithUser();
    const endpoint = await testPrisma.endpoint.create({ data: { organizationId: actor.organizationId, name: 'primary', url: 'https://hooks.example.com', signingSecretCiphertext: 'cipher', secretKeyVersion: 'v1' } });
    const event = await testPrisma.event.create({ data: { organizationId: actor.organizationId, publicId: newPublicId('evt'), eventType: 'order.created', payload: { data: {} }, createdAt: new Date('2026-12-21T12:15:00.000Z') } });
    await testPrisma.delivery.create({ data: { organizationId: actor.organizationId, eventId: event.id, endpointId: endpoint.id, publicId: newPublicId('dlv'), status: 'FAILED', createdAt: new Date('2026-12-21T12:30:00.000Z') } });
    const from = '2026-12-21T12:00:00.000Z'; const to = '2026-12-21T14:00:00.000Z';
    const response = await request(app).get('/api/v1/analytics/timeseries').query({ from, to, bucket: 'hour', endpoint_id: endpoint.id }).set(actor.headers);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data.series).toHaveLength(2);
    expect(response.body.data.series[0]).toMatchObject({ events_received: 1, failed: 1 });
    const tooMany = await request(app).get('/api/v1/analytics/timeseries').query({ from, to: '2026-12-22T12:01:00.000Z', bucket: 'minute' }).set(actor.headers);
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.error.code).toBe('VALIDATION_ERROR');
  });
});

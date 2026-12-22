import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { generateApiKey, newPublicId } from '@hookrelay/core';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { addMemberToOrg, createOrgWithUser } from './helpers/factories.js';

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
  SSRF_ALLOW_PRIVATE: 'true',
});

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
  });
}

async function makeApiKey(organizationId: string): Promise<{ id: string }> {
  const generated = generateApiKey(env.API_KEY_PEPPER);
  const key = await testPrisma.apiKey.create({
    data: {
      organizationId,
      name: 'phase 7 isolation fixture',
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
    },
  });
  return { id: key.id };
}

describe('tenant isolation across all resource routes', () => {
  beforeEach(resetDb);
  afterAll(async () => testPrisma.$disconnect());

  it('returns 404 for foreign IDs and exposes no foreign list or analytics data', async () => {
    const app = makeApp();
    const orgA = await createOrgWithUser({ role: 'OWNER' });
    const orgB = await createOrgWithUser({ role: 'OWNER' });
    const memberA = await addMemberToOrg(orgA.organizationId, 'DEVELOPER');
    const memberARecord = await testPrisma.organizationMember.findFirstOrThrow({
      where: { organizationId: orgA.organizationId, userId: memberA.userId },
    });
    const apiKey = await makeApiKey(orgA.organizationId);
    const endpoint = await testPrisma.endpoint.create({
      data: {
        organizationId: orgA.organizationId,
        name: 'Org A endpoint',
        url: 'http://receiver.example/hook',
        signingSecretCiphertext: 'ciphertext',
        secretKeyVersion: 'v1',
        subscriptions: { create: [{ eventType: 'tenant.test' }] },
      },
    });
    const event = await testPrisma.event.create({
      data: {
        organizationId: orgA.organizationId,
        publicId: newPublicId('evt'),
        eventType: 'tenant.test',
        payload: { event_type: 'tenant.test', data: {} },
      },
    });
    const delivery = await testPrisma.delivery.create({
      data: {
        organizationId: orgA.organizationId,
        eventId: event.id,
        endpointId: endpoint.id,
        publicId: newPublicId('dlv'),
        status: 'FAILED',
        attemptCount: 1,
        maxAttempts: 1,
      },
    });

    expect((await request(app).get('/api/v1/events').set(orgB.headers)).body.data).toEqual([]);
    expect((await request(app).get('/api/v1/deliveries').set(orgB.headers)).body.data).toEqual([]);
    expect((await request(app).get('/api/v1/endpoints').set(orgB.headers)).body.data).toEqual([]);
    expect((await request(app).get('/api/v1/api-keys').set(orgB.headers)).body.data).toEqual([]);
    expect((await request(app).get('/api/v1/members').set(orgB.headers)).body.data).toHaveLength(1);

    const overview = await request(app)
      .get('/api/v1/analytics/overview')
      .query({ from: '2026-01-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' })
      .set(orgB.headers);
    expect(overview.status).toBe(200);
    expect(overview.body.data.events_received).toBe(0);
    expect(overview.body.data.deliveries).toEqual({
      succeeded: 0,
      failed: 0,
      pending: 0,
      processing: 0,
      retry_wait: 0,
      cancelled: 0,
    });

    const timeseries = await request(app)
      .get('/api/v1/analytics/timeseries')
      .query({ from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T01:00:00.000Z', bucket: 'hour' })
      .set(orgB.headers);
    expect(timeseries.status).toBe(200);
    expect(timeseries.body.data.series).toEqual([
      expect.objectContaining({ events_received: 0, succeeded: 0, failed: 0, pending: 0 }),
    ]);

    const foreignIdRequests = [
      request(app).get(`/api/v1/events/${event.publicId}`).set(orgB.headers),
      request(app).get(`/api/v1/deliveries/${delivery.publicId}`).set(orgB.headers),
      request(app).get(`/api/v1/deliveries/${delivery.publicId}/attempts`).set(orgB.headers),
      request(app).post(`/api/v1/deliveries/${delivery.publicId}/replay`).set(orgB.headers),
      request(app).post(`/api/v1/deliveries/${delivery.publicId}/cancel`).set(orgB.headers),
      request(app).get(`/api/v1/endpoints/${endpoint.id}`).set(orgB.headers),
      request(app)
        .patch(`/api/v1/endpoints/${endpoint.id}`)
        .set(orgB.headers)
        .send({ name: 'hacked' }),
      request(app)
        .put(`/api/v1/endpoints/${endpoint.id}/subscriptions`)
        .set(orgB.headers)
        .send({ subscriptions: ['hacked'] }),
      request(app).delete(`/api/v1/endpoints/${endpoint.id}`).set(orgB.headers),
      request(app).post(`/api/v1/endpoints/${endpoint.id}/rotate-secret`).set(orgB.headers),
      request(app)
        .post(`/api/v1/endpoints/${endpoint.id}/replay-failed`)
        .set(orgB.headers)
        .send({ limit: 1 }),
      request(app).delete(`/api/v1/api-keys/${apiKey.id}`).set(orgB.headers),
      request(app)
        .patch(`/api/v1/members/${memberARecord.id}`)
        .set(orgB.headers)
        .send({ role: 'VIEWER' }),
      request(app).delete(`/api/v1/members/${memberARecord.id}`).set(orgB.headers),
    ];

    const responses = await Promise.all(foreignIdRequests);
    expect(responses.map((response) => response.status)).toEqual(
      new Array(responses.length).fill(404),
    );

    const [endpointAfter, deliveryAfter, apiKeyAfter, memberAfter] = await Promise.all([
      testPrisma.endpoint.findUniqueOrThrow({ where: { id: endpoint.id } }),
      testPrisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } }),
      testPrisma.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } }),
      testPrisma.organizationMember.findFirstOrThrow({
        where: { organizationId: orgA.organizationId, userId: memberA.userId },
      }),
    ]);
    expect(endpointAfter.name).toBe('Org A endpoint');
    expect(endpointAfter.isActive).toBe(true);
    expect(deliveryAfter.status).toBe('FAILED');
    expect(apiKeyAfter.revokedAt).toBeNull();
    expect(memberAfter.role).toBe('DEVELOPER');
  });
});

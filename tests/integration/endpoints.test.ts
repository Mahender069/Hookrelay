import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { decryptSecret, type DnsResolver } from '@hookrelay/core';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { addMemberToOrg, createOrgWithUser } from './helpers/factories.js';

const encryptionKey = randomBytes(32).toString('base64');

const testEnv = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL:
    process.env.DATABASE_URL_TEST ??
    'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  RABBITMQ_URL: process.env.RABBITMQ_URL ?? 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: encryptionKey,
  SSRF_ALLOW_PRIVATE: 'false',
});

const publicDns: DnsResolver = async (hostname) => {
  if (hostname === 'rebind.example.com') {
    return ['10.0.0.42'];
  }
  return ['93.184.216.34'];
};

function makeTestApp() {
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
    resolveDns: publicDns,
  });
}

describe('/api/v1/endpoints (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('creates an endpoint, encrypts the secret at rest, and never returns it on subsequent reads', async () => {
    const app = makeTestApp();
    const actor = await createOrgWithUser({ role: 'DEVELOPER' });

    const createRes = await request(app)
      .post('/api/v1/endpoints')
      .set(actor.headers)
      .send({
        name: 'Payments',
        url: 'https://hooks.example.com/payments',
        timeout_ms: 5000,
        subscriptions: ['payment.succeeded', 'payment.failed'],
      });

    expect(createRes.status).toBe(201);
    const created = createRes.body.data;
    expect(created.signing_secret).toMatch(/^whsec_/);
    expect(created.subscriptions).toEqual(['payment.failed', 'payment.succeeded']);

    const dbRow = await testPrisma.endpoint.findUniqueOrThrow({ where: { id: created.id } });
    expect(dbRow.signingSecretCiphertext).not.toBe(created.signing_secret);
    expect(decryptSecret(dbRow.signingSecretCiphertext, encryptionKey)).toBe(
      created.signing_secret,
    );

    const listRes = await request(app).get('/api/v1/endpoints').set(actor.headers);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.data[0].signing_secret).toBeUndefined();
    expect(listRes.body.data[0].signingSecretCiphertext).toBeUndefined();

    const getRes = await request(app)
      .get(`/api/v1/endpoints/${created.id}`)
      .set(actor.headers);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.signing_secret).toBeUndefined();
    expect(getRes.body.data.health).toEqual({
      pending: 0,
      processing: 0,
      retry_wait: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
    });
  });

  it('updates, replaces subscriptions, soft-disables, and rotates secret with audit log', async () => {
    const app = makeTestApp();
    const admin = await createOrgWithUser({ role: 'ADMIN' });

    const createRes = await request(app)
      .post('/api/v1/endpoints')
      .set(admin.headers)
      .send({
        name: 'Orders',
        url: 'https://hooks.example.com/orders',
        subscriptions: ['order.created'],
      });
    const endpointId = createRes.body.data.id as string;
    const initialSecret = createRes.body.data.signing_secret as string;

    const patchRes = await request(app)
      .patch(`/api/v1/endpoints/${endpointId}`)
      .set(admin.headers)
      .send({ name: 'Orders v2', timeout_ms: 8000 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.name).toBe('Orders v2');
    expect(patchRes.body.data.timeout_ms).toBe(8000);

    const subRes = await request(app)
      .put(`/api/v1/endpoints/${endpointId}/subscriptions`)
      .set(admin.headers)
      .send({ subscriptions: ['order.paid', 'order.refunded'] });
    expect(subRes.status).toBe(200);
    expect(subRes.body.data.subscriptions).toEqual(['order.paid', 'order.refunded']);

    const rotateRes = await request(app)
      .post(`/api/v1/endpoints/${endpointId}/rotate-secret`)
      .set(admin.headers);
    expect(rotateRes.status).toBe(200);
    expect(rotateRes.body.data.signing_secret).toMatch(/^whsec_/);
    expect(rotateRes.body.data.signing_secret).not.toBe(initialSecret);

    const audit = await testPrisma.auditLog.findFirst({
      where: { organizationId: admin.organizationId, action: 'endpoint.rotate_secret' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.targetId).toBe(endpointId);
    expect(audit?.actorUserId).toBe(admin.userId);

    const deleteRes = await request(app)
      .delete(`/api/v1/endpoints/${endpointId}`)
      .set(admin.headers);
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body.data.is_active).toBe(false);
    expect(deleteRes.body.data.disabled_at).not.toBeNull();
  });

  it('enforces RBAC roles across VIEWER, DEVELOPER, and ADMIN', async () => {
    const app = makeTestApp();
    const admin = await createOrgWithUser({ role: 'ADMIN' });
    const viewer = await addMemberToOrg(admin.organizationId, 'VIEWER');
    const developer = await addMemberToOrg(admin.organizationId, 'DEVELOPER');

    const viewerCreate = await request(app)
      .post('/api/v1/endpoints')
      .set(viewer.headers)
      .send({
        name: 'Blocked',
        url: 'https://hooks.example.com/blocked',
        subscriptions: ['test.event'],
      });
    expect(viewerCreate.status).toBe(403);

    const devCreate = await request(app)
      .post('/api/v1/endpoints')
      .set(developer.headers)
      .send({
        name: 'Allowed',
        url: 'https://hooks.example.com/allowed',
        subscriptions: ['test.event'],
      });
    expect(devCreate.status).toBe(201);
    const endpointId = devCreate.body.data.id as string;

    const viewerGet = await request(app)
      .get(`/api/v1/endpoints/${endpointId}`)
      .set(viewer.headers);
    expect(viewerGet.status).toBe(200);

    const devRotate = await request(app)
      .post(`/api/v1/endpoints/${endpointId}/rotate-secret`)
      .set(developer.headers);
    expect(devRotate.status).toBe(403);

    const adminRotate = await request(app)
      .post(`/api/v1/endpoints/${endpointId}/rotate-secret`)
      .set(admin.headers);
    expect(adminRotate.status).toBe(200);
  });

  it('enforces tenant isolation by returning 404 for another organization endpoint', async () => {
    const app = makeTestApp();
    const orgA = await createOrgWithUser({ role: 'OWNER' });
    const orgB = await createOrgWithUser({ role: 'OWNER' });

    const createRes = await request(app)
      .post('/api/v1/endpoints')
      .set(orgA.headers)
      .send({
        name: 'Org A Endpoint',
        url: 'https://hooks.example.com/org-a',
        subscriptions: ['payment.succeeded'],
      });
    const endpointId = createRes.body.data.id as string;

    expect((await request(app).get(`/api/v1/endpoints/${endpointId}`).set(orgB.headers)).status).toBe(
      404,
    );
    expect(
      (
        await request(app)
          .patch(`/api/v1/endpoints/${endpointId}`)
          .set(orgB.headers)
          .send({ name: 'Hacked' })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .put(`/api/v1/endpoints/${endpointId}/subscriptions`)
          .set(orgB.headers)
          .send({ subscriptions: ['hacked.event'] })
      ).status,
    ).toBe(404);
    expect(
      (await request(app).post(`/api/v1/endpoints/${endpointId}/rotate-secret`).set(orgB.headers))
        .status,
    ).toBe(404);
    expect(
      (await request(app).delete(`/api/v1/endpoints/${endpointId}`).set(orgB.headers)).status,
    ).toBe(404);

    const intact = await testPrisma.endpoint.findUniqueOrThrow({ where: { id: endpointId } });
    expect(intact.name).toBe('Org A Endpoint');
    expect(intact.isActive).toBe(true);
  });

  it('rejects unsafe SSRF URLs with 422 ENDPOINT_URL_REJECTED', async () => {
    const app = makeTestApp();
    const actor = await createOrgWithUser({ role: 'DEVELOPER' });

    for (const unsafeUrl of [
      'http://hooks.example.com/insecure',
      'https://127.0.0.1/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://rebind.example.com/hook',
    ]) {
      const res = await request(app)
        .post('/api/v1/endpoints')
        .set(actor.headers)
        .send({
          name: 'Unsafe',
          url: unsafeUrl,
          subscriptions: ['payment.succeeded'],
        });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('ENDPOINT_URL_REJECTED');
    }
  });
});

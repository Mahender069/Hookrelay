import { randomBytes } from 'node:crypto';
import express from 'express';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { createAuthenticateApiKey } from '../../apps/api/src/middleware/authenticate-api-key.js';
import { createErrorHandler } from '../../apps/api/src/middleware/error-handler.js';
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
  });
}

describe('/api/v1/api-keys & authenticate-api-key (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('creates key once, lists without secret/hash, revokes idempotently with audit log', async () => {
    const app = makeApp();
    const admin = await createOrgWithUser({ role: 'ADMIN' });
    const developer = await addMemberToOrg(admin.organizationId, 'DEVELOPER');

    const devCreate = await request(app)
      .post('/api/v1/api-keys')
      .set(developer.headers)
      .send({ name: 'Blocked' });
    expect(devCreate.status).toBe(403);

    const createRes = await request(app)
      .post('/api/v1/api-keys')
      .set(admin.headers)
      .send({ name: 'Production Key' });
    expect(createRes.status).toBe(201);
    const created = createRes.body.data;
    expect(created.key).toMatch(/^hr_live_[0-9a-f]{8}_/);

    const listRes = await request(app).get('/api/v1/api-keys').set(admin.headers);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.data[0].key).toBeUndefined();
    expect(listRes.body.data[0].keyHash).toBeUndefined();

    // Verify bearer middleware accepts valid key
    const bearerApp = express();
    bearerApp.get('/probe', createAuthenticateApiKey(testPrisma, testEnv), (_req, res) => {
      res.json({ organizationId: res.locals.organizationId });
    });
    bearerApp.use(createErrorHandler(createLogger({ level: 'silent' })));

    const probeOk = await request(bearerApp)
      .get('/probe')
      .set('Authorization', `Bearer ${created.key}`);
    expect(probeOk.status).toBe(200);
    expect(probeOk.body.organizationId).toBe(admin.organizationId);

    // Revoke idempotently
    const revoke1 = await request(app)
      .delete(`/api/v1/api-keys/${created.id}`)
      .set(admin.headers);
    expect(revoke1.status).toBe(200);
    expect(revoke1.body.data.revoked_at).not.toBeNull();

    const revoke2 = await request(app)
      .delete(`/api/v1/api-keys/${created.id}`)
      .set(admin.headers);
    expect(revoke2.status).toBe(200);

    const auditCount = await testPrisma.auditLog.count({
      where: { organizationId: admin.organizationId, action: 'api_key.revoke' },
    });
    expect(auditCount).toBe(1);

    // Revoked key is rejected
    const probeRevoked = await request(bearerApp)
      .get('/probe')
      .set('Authorization', `Bearer ${created.key}`);
    expect(probeRevoked.status).toBe(401);
  });

  it('rejects expired and tampered API keys', async () => {
    const app = makeApp();
    const admin = await createOrgWithUser({ role: 'ADMIN' });

    const createRes = await request(app)
      .post('/api/v1/api-keys')
      .set(admin.headers)
      .send({ name: 'Expiring Key' });
    const fullKey = createRes.body.data.key as string;
    const keyId = createRes.body.data.id as string;

    const bearerApp = express();
    bearerApp.get('/probe', createAuthenticateApiKey(testPrisma, testEnv), (_req, res) => {
      res.json({ ok: true });
    });
    bearerApp.use(createErrorHandler(createLogger({ level: 'silent' })));

    const tampered = await request(bearerApp)
      .get('/probe')
      .set('Authorization', `Bearer ${fullKey}tampered`);
    expect(tampered.status).toBe(401);

    await testPrisma.apiKey.update({
      where: { id: keyId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const expired = await request(bearerApp)
      .get('/probe')
      .set('Authorization', `Bearer ${fullKey}`);
    expect(expired.status).toBe(401);
  });
});

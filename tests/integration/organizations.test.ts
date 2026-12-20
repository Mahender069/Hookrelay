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
  });
}

describe('/api/v1/organizations & /members (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it('creates an organization and manages members with last-OWNER protection', async () => {
    const app = makeApp();
    const owner = await createOrgWithUser({ role: 'OWNER' });
    const otherUser = await createOrgWithUser({ role: 'OWNER', email: 'invitee@example.com' });

    const newOrgRes = await request(app)
      .post('/api/v1/organizations')
      .set({
        Cookie: owner.cookie,
        Origin: 'http://localhost:3000',
        'X-Requested-With': 'hookrelay-dashboard',
      })
      .send({ name: 'Second Org' });
    expect(newOrgRes.status).toBe(201);
    expect(newOrgRes.body.data.role).toBe('OWNER');

    const addRes = await request(app)
      .post('/api/v1/members')
      .set(owner.headers)
      .send({ email: 'invitee@example.com', role: 'DEVELOPER' });
    expect(addRes.status).toBe(201);
    const addedMemberId = addRes.body.data.id as string;
    expect(otherUser.userId).toBe(addRes.body.data.user_id);

    const listRes = await request(app).get('/api/v1/members').set(owner.headers);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(2);

    const ownerMembership = (listRes.body.data as { id: string; role: string }[]).find(
      (m) => m.role === 'OWNER',
    )!;

    // Cannot demote or remove last OWNER
    const demoteLast = await request(app)
      .patch(`/api/v1/members/${ownerMembership.id}`)
      .set(owner.headers)
      .send({ role: 'ADMIN' });
    expect(demoteLast.status).toBe(409);
    expect(demoteLast.body.error.code).toBe('STATE_CONFLICT');

    const removeLast = await request(app)
      .delete(`/api/v1/members/${ownerMembership.id}`)
      .set(owner.headers);
    expect(removeLast.status).toBe(409);

    // Update and remove non-OWNER member
    const patchRes = await request(app)
      .patch(`/api/v1/members/${addedMemberId}`)
      .set(owner.headers)
      .send({ role: 'ADMIN' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.role).toBe('ADMIN');

    const delRes = await request(app)
      .delete(`/api/v1/members/${addedMemberId}`)
      .set(owner.headers);
    expect(delRes.status).toBe(204);
  });

  it('prevents non-OWNER ADMIN from modifying or adding OWNER', async () => {
    const app = makeApp();
    const owner = await createOrgWithUser({ role: 'OWNER' });
    const admin = await addMemberToOrg(owner.organizationId, 'ADMIN');
    await createOrgWithUser({ role: 'OWNER', email: 'candidate@example.com' });

    const addOwnerRes = await request(app)
      .post('/api/v1/members')
      .set(admin.headers)
      .send({ email: 'candidate@example.com', role: 'OWNER' });
    expect(addOwnerRes.status).toBe(403);
  });
});

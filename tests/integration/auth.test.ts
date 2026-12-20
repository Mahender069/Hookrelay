import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { parseEnv } from '@hookrelay/config';
import { createLogger } from '@hookrelay/observability';
import { createApp } from '../../apps/api/src/app.js';
import { resetDb, testPrisma } from './helpers/db.js';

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

describe('/api/v1/auth & /me (integration)', () => {
  const redis = new Redis(testEnv.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });

  beforeEach(async () => {
    await resetDb();
    if (redis.status === 'wait') {
      await redis.connect();
    }
    await redis.flushdb();
  });

  afterAll(async () => {
    await Promise.allSettled([testPrisma.$disconnect(), redis.quit()]);
  });

  function makeApp(customRedis: Redis = redis) {
    return createApp({
      env: testEnv,
      logger: createLogger({ level: 'silent' }),
      prisma: testPrisma,
      redis: customRedis,
      healthChecker: {
        checkDb: async () => true,
        checkRedis: async () => true,
        checkRabbitmq: async () => true,
      },
    });
  }

  it('registers a user+org+OWNER, logs out, and logs back in', async () => {
    const app = makeApp();

    const regRes = await request(app).post('/api/v1/auth/register').send({
      name: 'Alice',
      email: 'Alice@Example.com',
      password: 'correct-horse-battery-staple',
      organization_name: 'Acme Corp',
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.data.user.email).toBe('alice@example.com');
    expect(regRes.body.data.organization.role).toBe('OWNER');

    const cookies = regRes.headers['set-cookie'] as unknown as string[];
    expect(cookies[0]).toContain('hr_session=');
    const sessionCookie = cookies[0]!.split(';')[0]!;

    const meRes = await request(app).get('/api/v1/me').set('Cookie', sessionCookie);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe('alice@example.com');
    expect(meRes.body.data.memberships).toHaveLength(1);
    expect(meRes.body.data.memberships[0].role).toBe('OWNER');

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', sessionCookie);
    expect(logoutRes.status).toBe(204);

    const meAfterLogout = await request(app).get('/api/v1/me').set('Cookie', sessionCookie);
    expect(meAfterLogout.status).toBe(401);

    const loginRes = await request(app).post('/api/v1/auth/login').send({
      email: 'alice@example.com',
      password: 'correct-horse-battery-staple',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers['set-cookie']).toBeDefined();
  });

  it('returns the exact same error for unknown email and wrong password', async () => {
    const app = makeApp();
    await request(app).post('/api/v1/auth/register').send({
      name: 'Bob',
      email: 'bob@example.com',
      password: 'correct-horse-battery-staple',
      organization_name: 'Bob Org',
    });

    const unknownRes = await request(app).post('/api/v1/auth/login').send({
      email: 'nobody@example.com',
      password: 'correct-horse-battery-staple',
    });

    const wrongPwRes = await request(app).post('/api/v1/auth/login').send({
      email: 'bob@example.com',
      password: 'wrong-password-123',
    });

    expect(unknownRes.status).toBe(401);
    expect(wrongPwRes.status).toBe(401);
    expect(unknownRes.body.error.code).toBe('UNAUTHENTICATED');
    expect(wrongPwRes.body.error.code).toBe('UNAUTHENTICATED');
    expect(unknownRes.body.error.message).toBe(wrongPwRes.body.error.message);
  });

  it('rejects expired sessions with 401', async () => {
    const app = makeApp();
    const regRes = await request(app).post('/api/v1/auth/register').send({
      name: 'Carol',
      email: 'carol@example.com',
      password: 'correct-horse-battery-staple',
      organization_name: 'Carol Org',
    });

    const sessionCookie = (regRes.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    await testPrisma.session.updateMany({
      where: { userId: regRes.body.data.user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const meRes = await request(app).get('/api/v1/me').set('Cookie', sessionCookie);
    expect(meRes.status).toBe(401);
  });

  it('fails closed on auth routes when Redis is unavailable', async () => {
    const brokenRedis = {
      status: 'ready',
      incr: async () => {
        throw new Error('Redis down');
      },
    } as unknown as Redis;

    const app = makeApp(brokenRedis);
    const res = await request(app).post('/api/v1/auth/login').send({
      email: 'any@example.com',
      password: 'any-password-123',
    });

    expect(res.status).toBe(503);
  });
});

import express from 'express';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { z } from '@hookrelay/contracts';
import { parseEnv } from '@hookrelay/config';
import type { Redis } from 'ioredis';
import type { PrismaClient } from '@hookrelay/database';
import { createLogger, requestIdMiddleware } from '@hookrelay/observability';
import { createApp } from './app.js';
import { AppError } from './errors/app-error.js';
import { createErrorHandler } from './middleware/error-handler.js';
import { validate } from './middleware/validate.js';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://hookrelay:hookrelay@localhost:5432/hookrelay_test',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: 'dGVzdC1lbmNyeXB0aW9uLWtleS0zMi1ieXRlcy0xMjM=',
});

const silentLogger = createLogger({ level: 'silent' });

describe('apps/api createApp & middleware', () => {
  it('returns 200 on /health when all dependencies are ok', async () => {
    const app = createApp({
      env: testEnv,
      logger: silentLogger,
      prisma: {} as PrismaClient,
      redis: {} as Redis,
      healthChecker: {
        checkDb: async () => true,
        checkRedis: async () => true,
        checkRabbitmq: async () => true,
      },
    });

    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      checks: { db: 'ok', redis: 'ok', rabbitmq: 'ok' },
    });
    expect(res.headers['x-request-id']).toMatch(/^req_/);
  });

  it('returns 503 on /health when any dependency fails', async () => {
    const app = createApp({
      env: testEnv,
      logger: silentLogger,
      prisma: {} as PrismaClient,
      redis: {} as Redis,
      healthChecker: {
        checkDb: async () => true,
        checkRedis: async () => false,
        checkRabbitmq: async () => true,
      },
    });

    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'degraded',
      checks: { db: 'ok', redis: 'error', rabbitmq: 'ok' },
    });
  });

  it('serves Prometheus metrics and a dependency-aware readiness endpoint', async () => {
    const app = createApp({
      env: testEnv,
      logger: silentLogger,
      prisma: {} as PrismaClient,
      redis: {} as Redis,
      healthChecker: {
        checkDb: async () => true,
        checkRedis: async () => true,
        checkRabbitmq: async () => true,
      },
    });

    const [metrics, ready] = await Promise.all([
      request(app).get('/metrics'),
      request(app).get('/ready'),
    ]);
    expect(metrics.status).toBe(200);
    expect(metrics.headers['content-type']).toContain('text/plain');
    expect(metrics.text).toContain('hookrelay_http_request_duration_seconds');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ok');
  });

  it('maps unknown routes to 404 NOT_FOUND with request_id', async () => {
    const app = createApp({
      env: testEnv,
      logger: silentLogger,
      prisma: {} as PrismaClient,
      redis: {} as Redis,
      healthChecker: {
        checkDb: async () => true,
        checkRedis: async () => true,
        checkRabbitmq: async () => true,
      },
    });

    const res = await request(app).get('/does-not-exist').set('X-Request-Id', 'req_custom_123');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
        request_id: 'req_custom_123',
      },
    });
  });

  it('maps AppError and Zod validate errors to the standard envelope', async () => {
    const app = express();
    app.use(requestIdMiddleware);
    app.use(express.json());
    app.post(
      '/test',
      validate({ body: z.object({ name: z.string().min(3) }) }),
      (_req, _res, next) => {
        next(new AppError('STATE_CONFLICT', 409, 'Already processed'));
      },
    );
    app.use(createErrorHandler(silentLogger));

    const invalidRes = await request(app).post('/test').send({ name: 'a' });
    expect(invalidRes.status).toBe(422);
    expect(invalidRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(invalidRes.body.error.details).toEqual([
      { path: 'name', message: expect.any(String) },
    ]);

    const conflictRes = await request(app).post('/test').send({ name: 'valid' });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error).toMatchObject({
      code: 'STATE_CONFLICT',
      message: 'Already processed',
      request_id: expect.stringMatching(/^req_/),
    });
  });
});

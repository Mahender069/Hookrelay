import { describe, it, expect } from 'vitest';
import { parseEnv } from './env.js';

const validEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://hookrelay:hookrelay@localhost:5432/hookrelay',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://hookrelay:hookrelay@localhost:5672',
  API_KEY_PEPPER: 'test-pepper-at-least-16-chars',
  ENDPOINT_SECRET_ENCRYPTION_KEY: 'dGVzdC1lbmNyeXB0aW9uLWtleS0zMi1ieXRlcy0xMjM=',
};

describe('parseEnv', () => {
  it('parses a valid environment and applies defaults', () => {
    const env = parseEnv(validEnv);
    expect(env.API_PORT).toBe(4000);
    expect(env.SSRF_ALLOW_PRIVATE).toBe(false);
    expect(env.DEFAULT_MAX_ATTEMPTS).toBe(8);
  });

  it('lists all missing required variables in one error', () => {
    expect(() => parseEnv({})).toThrowError(/DATABASE_URL[\s\S]*REDIS_URL[\s\S]*RABBITMQ_URL/);
  });

  it('rejects invalid port numbers', () => {
    expect(() => parseEnv({ ...validEnv, API_PORT: '99999' })).toThrowError(/API_PORT/);
  });

  it('refuses to start if SSRF_ALLOW_PRIVATE is true in production', () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        NODE_ENV: 'production',
        SSRF_ALLOW_PRIVATE: 'true',
      }),
    ).toThrowError(/SSRF_ALLOW_PRIVATE/);
  });
});

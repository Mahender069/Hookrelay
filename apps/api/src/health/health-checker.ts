import amqplib from 'amqplib';
import type { Redis } from 'ioredis';
import type { PrismaClient } from '@hookrelay/database';
import type { HealthChecker } from './health.route.js';

export interface HealthCheckerDeps {
  prisma: PrismaClient;
  redis: Redis;
  rabbitmqUrl: string;
}

/**
 * Creates dependency health checks for PostgreSQL, Redis, and RabbitMQ.
 */
export function createHealthChecker(deps: HealthCheckerDeps): HealthChecker {
  return {
    async checkDb() {
      await deps.prisma.$queryRaw`SELECT 1`;
      return true;
    },
    async checkRedis() {
      if (deps.redis.status === 'wait') {
        await deps.redis.connect();
      }
      const pong = await deps.redis.ping();
      return pong === 'PONG';
    },
    async checkRabbitmq() {
      const conn = await amqplib.connect(deps.rabbitmqUrl);
      await conn.close();
      return true;
    },
  };
}

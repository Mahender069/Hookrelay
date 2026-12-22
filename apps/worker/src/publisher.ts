import { setTimeout as delay } from 'node:timers/promises';
import type { ChannelModel, ConfirmChannel } from 'amqplib';
import { loadEnv } from '@hookrelay/config';
import { createPrismaClient } from '@hookrelay/database';
import { createLogger, startMetricsServer } from '@hookrelay/observability';
import { assertDeliveryTopology } from './queues/topology.js';
import { connectRabbit } from './queues/connection.js';
import { publishOutboxBatch } from './services/outbox.service.js';

const env = loadEnv();
const prisma = createPrismaClient(env.DATABASE_URL);
const logger = createLogger({ level: env.LOG_LEVEL, name: 'outbox-publisher' });
const metricsServer = startMetricsServer(env.METRICS_PORT);

export async function runPublisher(signal: AbortSignal): Promise<void> {
  let reconnectDelayMs = 1000;
  while (!signal.aborted) {
    let connection: ChannelModel | undefined;
    let channel: ConfirmChannel | undefined;
    try {
      const activeConnection = await connectRabbit(env.RABBITMQ_URL);
      connection = activeConnection;
      activeConnection.on('error', (error) =>
        logger.error({ err: error }, 'RabbitMQ connection error'),
      );
      const activeChannel = await activeConnection.createConfirmChannel();
      channel = activeChannel;
      await assertDeliveryTopology(activeChannel);
      reconnectDelayMs = 1000;
      logger.info('outbox publisher connected');
      while (!signal.aborted) {
        const published = await publishOutboxBatch(prisma, activeChannel, env);
        if (published > 0) logger.info({ published }, 'published confirmed outbox batch');
        if (published === 0) await delay(env.OUTBOX_POLL_INTERVAL_MS, undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) {
        logger.error({ err: error, reconnectDelayMs }, 'publisher loop failed; reconnecting');
        try {
          await delay(reconnectDelayMs, undefined, { signal });
        } catch {
          // AbortSignal ends the reconnect delay during shutdown.
        }
        reconnectDelayMs = Math.min(30_000, reconnectDelayMs * 2);
      }
    } finally {
      await Promise.allSettled([channel?.close(), connection?.close()]);
    }
  }
}

const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => controller.abort());
}
void runPublisher(controller.signal)
  .catch((error: unknown) => {
    logger.error({ err: error }, 'publisher stopped unexpectedly');
    process.exitCode = 1;
  })
  .finally(async () => {
    metricsServer?.close();
    await prisma.$disconnect();
  });

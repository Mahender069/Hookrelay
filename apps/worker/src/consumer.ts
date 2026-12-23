import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { Channel, ChannelModel } from 'amqplib';
import { loadEnv } from '@hookrelay/config';
import { createPrismaClient } from '@hookrelay/database';
import { appMetrics, createLogger, startMetricsServer } from '@hookrelay/observability';
import { handleDeliveryMessage } from './consumer-handler.js';
import {
  DELIVERY_DEAD_LETTER_QUEUE,
  DELIVERY_QUEUE,
  assertDeliveryTopology,
} from './queues/topology.js';
import { connectRabbit } from './queues/connection.js';
import { DeliveryService } from './services/delivery.service.js';

const env = loadEnv();
const prisma = createPrismaClient(env.DATABASE_URL);
const logger = createLogger({ level: env.LOG_LEVEL, name: 'delivery-consumer' });
const metricsServer = startMetricsServer(env.METRICS_PORT);
const workerId = `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;

export async function runConsumer(signal: AbortSignal): Promise<void> {
  let connection: ChannelModel | undefined;
  let channel: Channel | undefined;
  const inFlight = new Set<Promise<void>>();
  let consumerTag: string | undefined;
  let reconnectDelayMs = 1000;
  while (!signal.aborted) {
    let queueMetricsTimer: NodeJS.Timeout | undefined;
    try {
      const activeConnection = await connectRabbit(env.RABBITMQ_URL);
      connection = activeConnection;
      activeConnection.on('error', (error) =>
        logger.error({ err: error }, 'RabbitMQ connection error'),
      );
      const activeChannel = await activeConnection.createChannel();
      channel = activeChannel;
      await assertDeliveryTopology(activeChannel);
      const refreshQueueMetrics = async (): Promise<void> => {
        try {
          const [pending, dead] = await Promise.all([
            activeChannel.checkQueue(DELIVERY_QUEUE),
            activeChannel.checkQueue(DELIVERY_DEAD_LETTER_QUEUE),
          ]);
          appMetrics.queueMessages.set({ queue: DELIVERY_QUEUE }, pending.messageCount);
          appMetrics.queueMessages.set({ queue: DELIVERY_DEAD_LETTER_QUEUE }, dead.messageCount);
        } catch {
          // Queue depth is diagnostic; a broker error must be handled by the consumer loop.
        }
      };
      await refreshQueueMetrics();
      queueMetricsTimer = setInterval(() => void refreshQueueMetrics(), 15_000);
      await activeChannel.prefetch(env.WORKER_PREFETCH);
      const deliveries = new DeliveryService(prisma, env, workerId);
      const result = await activeChannel.consume(
        DELIVERY_QUEUE,
        (message) => {
          if (message === null) return;
          const task = handleDeliveryMessage(
            message,
            activeChannel,
            (id) => deliveries.process(id),
            (error, messageId) =>
              logger.error({ err: error, messageId, workerId }, 'delivery handler failed'),
          );
          inFlight.add(task);
          appMetrics.workerInflight.set(inFlight.size);
          void task.then(
            () => {
              inFlight.delete(task);
              appMetrics.workerInflight.set(inFlight.size);
            },
            () => {
              inFlight.delete(task);
              appMetrics.workerInflight.set(inFlight.size);
            },
          );
        },
        { noAck: false },
      );
      consumerTag = result.consumerTag;
      reconnectDelayMs = 1000;
      logger.info({ workerId, consumerTag }, 'delivery consumer connected');
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', () => resolve(), { once: true });
      });
      await activeChannel.cancel(consumerTag);
      await Promise.race([
        Promise.allSettled([...inFlight]),
        delay(env.MAX_ENDPOINT_TIMEOUT_MS + env.DELIVERY_LEASE_SLACK_MS),
      ]);
      break;
    } catch (error) {
      if (!signal.aborted) {
        logger.error(
          { err: error, reconnectDelayMs, workerId },
          'consumer loop failed; reconnecting',
        );
        try {
          await delay(reconnectDelayMs, undefined, { signal });
        } catch {
          // AbortSignal ends the reconnect delay during shutdown.
        }
        reconnectDelayMs = Math.min(30_000, reconnectDelayMs * 2);
      }
    } finally {
      if (queueMetricsTimer) clearInterval(queueMetricsTimer);
      await Promise.allSettled([channel?.close(), connection?.close()]);
      channel = undefined;
      connection = undefined;
      consumerTag = undefined;
    }
  }
}

const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => controller.abort());
}
void runConsumer(controller.signal)
  .catch((error: unknown) => {
    logger.error({ err: error }, 'consumer stopped unexpectedly');
    process.exitCode = 1;
  })
  .finally(async () => {
    metricsServer?.close();
    await prisma.$disconnect();
  });

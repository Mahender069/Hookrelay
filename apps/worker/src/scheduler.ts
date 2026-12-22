import { loadEnv } from '@hookrelay/config';
import { createPrismaClient } from '@hookrelay/database';
import { createLogger, startMetricsServer } from '@hookrelay/observability';
import { runScheduler } from './services/scheduler.service.js';

const env = loadEnv();
const prisma = createPrismaClient(env.DATABASE_URL);
const logger = createLogger({ level: env.LOG_LEVEL, name: 'delivery-scheduler' });
const metricsServer = startMetricsServer(env.METRICS_PORT);
const controller = new AbortController();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => controller.abort());
}

void runScheduler(
  controller.signal,
  prisma,
  {
    batchSize: env.SCHEDULER_BATCH_SIZE,
    pendingSweepAfterSecs: env.PENDING_SWEEP_AFTER_SECS,
    retryBaseDelayMs: env.RETRY_BASE_DELAY_MS,
    retryMaxDelayMs: env.RETRY_MAX_DELAY_MS,
    pollIntervalMs: env.SCHEDULER_POLL_INTERVAL_MS,
    leaseReaperIntervalMs: 10_000,
    pendingSweeperIntervalMs: 60_000,
    cleanupIntervalMs: env.CLEANUP_INTERVAL_MS,
    cleanup: {
      batchSize: env.CLEANUP_BATCH_SIZE,
      eventRetentionDays: env.EVENT_RETENTION_DAYS,
      outboxRetentionDays: env.OUTBOX_RETENTION_DAYS,
      auditLogRetentionDays: env.AUDIT_LOG_RETENTION_DAYS,
    },
  },
  {
    onLoopResult: (loop, touched) => logger.info({ loop, touched }, 'scheduler loop completed'),
  },
)
  .catch((error: unknown) => {
    logger.error({ err: error }, 'scheduler stopped unexpectedly');
    process.exitCode = 1;
  })
  .finally(async () => {
    metricsServer?.close();
    await prisma.$disconnect();
  });

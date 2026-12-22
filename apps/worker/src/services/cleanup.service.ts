import type { Clock } from '@hookrelay/core';
import { systemClock } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';

export interface CleanupConfig {
  batchSize: number;
  eventRetentionDays: number;
  outboxRetentionDays: number;
  auditLogRetentionDays: number;
}

export interface CleanupDependencies {
  clock?: Clock;
}

/**
 * Deletes bounded batches in one short transaction. Keeping the event delete in the
 * database lets PostgreSQL cascade delivery and attempt history without loading IDs
 * into the scheduler process or holding a long-running application transaction.
 */
export async function runCleanupOnce(
  prisma: PrismaClient,
  config: CleanupConfig,
  dependencies: CleanupDependencies = {},
): Promise<number> {
  const now = dependencies.clock?.now() ?? systemClock.now();
  const eventCutoff = new Date(now.getTime() - config.eventRetentionDays * 86_400_000);
  const outboxCutoff = new Date(now.getTime() - config.outboxRetentionDays * 86_400_000);
  const auditCutoff = new Date(now.getTime() - config.auditLogRetentionDays * 86_400_000);

  return prisma.$transaction(async (tx) => {
    const events = await tx.$executeRaw`
      WITH doomed AS (
        SELECT id FROM events
        WHERE created_at < ${eventCutoff}
        ORDER BY created_at
        LIMIT ${config.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM events WHERE id IN (SELECT id FROM doomed)
    `;
    const outbox = await tx.$executeRaw`
      WITH doomed AS (
        SELECT id FROM outbox_messages
        WHERE published_at IS NOT NULL AND published_at < ${outboxCutoff}
        ORDER BY published_at
        LIMIT ${config.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM outbox_messages WHERE id IN (SELECT id FROM doomed)
    `;
    const sessions = await tx.$executeRaw`
      WITH doomed AS (
        SELECT id FROM sessions
        WHERE expires_at < ${now}
        ORDER BY expires_at
        LIMIT ${config.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM sessions WHERE id IN (SELECT id FROM doomed)
    `;
    const idempotencyKeys = await tx.$executeRaw`
      WITH doomed AS (
        SELECT id FROM idempotency_keys
        WHERE expires_at < ${now}
        ORDER BY expires_at
        LIMIT ${config.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM idempotency_keys WHERE id IN (SELECT id FROM doomed)
    `;
    const auditLogs = await tx.$executeRaw`
      WITH doomed AS (
        SELECT id FROM audit_logs
        WHERE created_at < ${auditCutoff}
        ORDER BY created_at
        LIMIT ${config.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM audit_logs WHERE id IN (SELECT id FROM doomed)
    `;
    return events + outbox + sessions + idempotencyKeys + auditLogs;
  });
}

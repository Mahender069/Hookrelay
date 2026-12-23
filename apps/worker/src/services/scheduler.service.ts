import type { Clock, Rng } from '@hookrelay/core';
import { decideNext, systemClock, systemRng } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';
import { runCleanupOnce, type CleanupConfig } from './cleanup.service.js';
import { refreshOperationalGauges } from './operational-metrics.service.js';

export interface SchedulerConfig {
  batchSize: number;
  pendingSweepAfterSecs: number;
  retryBaseDelayMs: number;
  retryMaxDelayMs: number;
  pollIntervalMs?: number;
  leaseReaperIntervalMs?: number;
  pendingSweeperIntervalMs?: number;
  cleanupIntervalMs?: number;
  cleanup?: CleanupConfig;
}

export interface SchedulerDependencies {
  clock?: Clock;
  random?: Rng;
}

interface DeliveryOrganizationRow {
  id: string;
  organizationId: string;
}

interface ExpiredLeaseRow {
  id: string;
  attemptCount: number;
  maxAttempts: number;
  endpointUrl: string;
}

function safeRequestUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}

function createOutboxData(row: DeliveryOrganizationRow, at: Date) {
  return {
    organizationId: row.organizationId,
    aggregateType: 'DELIVERY',
    aggregateId: row.id,
    messageType: 'DELIVERY_REQUESTED',
    payload: { delivery_id: row.id },
    availableAt: at,
    createdAt: at,
  } as const;
}

export async function runDueRetryOnce(
  prisma: PrismaClient,
  config: SchedulerConfig,
  dependencies: SchedulerDependencies = {},
): Promise<number> {
  const at = dependencies.clock?.now() ?? systemClock.now();
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<DeliveryOrganizationRow[]>`
      WITH due AS (
        SELECT id
        FROM deliveries
        WHERE status = 'RETRY_WAIT' AND next_attempt_at <= ${at}
        ORDER BY next_attempt_at
        LIMIT ${config.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE deliveries d
      SET status = 'PENDING', next_attempt_at = NULL, updated_at = ${at}
      FROM due
      WHERE d.id = due.id
      RETURNING d.id, d.organization_id AS "organizationId"
    `;
    for (const row of rows) {
      await tx.outboxMessage.create({ data: createOutboxData(row, at) });
    }
    return rows.length;
  });
}

export async function runLeaseReaperOnce(
  prisma: PrismaClient,
  config: SchedulerConfig,
  dependencies: SchedulerDependencies = {},
): Promise<number> {
  const at = dependencies.clock?.now() ?? systemClock.now();
  const random = dependencies.random ?? systemRng;
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<ExpiredLeaseRow[]>`
      SELECT d.id,
             d.attempt_count AS "attemptCount",
             d.max_attempts AS "maxAttempts",
             e.url AS "endpointUrl"
      FROM deliveries d
      JOIN endpoints e ON e.id = d.endpoint_id
      WHERE d.status = 'PROCESSING' AND d.lease_expires_at < ${at}
      ORDER BY d.lease_expires_at
      LIMIT ${config.batchSize}
      FOR UPDATE OF d SKIP LOCKED
    `;
    let touched = 0;
    for (const row of rows) {
      const decision = decideNext({
        outcome: 'RETRYABLE_FAILURE',
        errorCode: 'LEASE_EXPIRED',
        attemptCount: row.attemptCount,
        maxAttempts: row.maxAttempts,
        now: at,
        random,
        config: {
          baseDelayMs: config.retryBaseDelayMs,
          maxDelayMs: config.retryMaxDelayMs,
        },
      });
      const updated = await tx.delivery.updateMany({
        where: {
          id: row.id,
          status: 'PROCESSING',
          leaseExpiresAt: { lt: at },
        },
        data: {
          status: decision.status,
          nextAttemptAt: decision.nextAttemptAt,
          lastAttemptAt: at,
          failedAt: decision.status === 'FAILED' ? at : null,
          lockedAt: null,
          lockedBy: null,
          leaseExpiresAt: null,
          updatedAt: at,
        },
      });
      if (updated.count !== 1) continue;

      await tx.deliveryAttempt.create({
        data: {
          deliveryId: row.id,
          attemptNumber: row.attemptCount,
          requestUrl: safeRequestUrl(row.endpointUrl),
          requestHeaders: {},
          responseStatusCode: null,
          responseHeaders: {},
          responseBodyExcerpt: null,
          errorCode: 'LEASE_EXPIRED',
          errorMessage: 'Worker lease expired before the attempt completed',
          durationMs: null,
          outcome: 'RETRYABLE_FAILURE',
          startedAt: at,
          finishedAt: at,
        },
      });
      touched += 1;
    }
    return touched;
  });
}

export async function runPendingSweeperOnce(
  prisma: PrismaClient,
  config: SchedulerConfig,
  dependencies: SchedulerDependencies = {},
): Promise<number> {
  const at = dependencies.clock?.now() ?? systemClock.now();
  const cutoff = new Date(at.getTime() - config.pendingSweepAfterSecs * 1_000);
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<DeliveryOrganizationRow[]>`
      SELECT d.id, d.organization_id AS "organizationId"
      FROM deliveries d
      WHERE d.status = 'PENDING'
        AND d.updated_at < ${cutoff}
        AND NOT EXISTS (
          SELECT 1
          FROM outbox_messages o
          WHERE o.aggregate_id = d.id AND o.published_at IS NULL
        )
      ORDER BY d.updated_at
      LIMIT ${config.batchSize}
      FOR UPDATE OF d SKIP LOCKED
    `;
    let touched = 0;
    for (const row of rows) {
      const updated = await tx.delivery.updateMany({
        where: { id: row.id, status: 'PENDING' },
        data: { updatedAt: at },
      });
      if (updated.count !== 1) continue;
      await tx.outboxMessage.create({ data: createOutboxData(row, at) });
      touched += 1;
    }
    return touched;
  });
}

export interface SchedulerLoopDependencies extends SchedulerDependencies {
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  onLoopResult?: (loop: SchedulerLoopName, touched: number) => void;
}

export type SchedulerLoopName = 'retry_due' | 'processing_stuck' | 'pending_stale' | 'cleanup';

function defaultSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

async function runLoop(
  signal: AbortSignal,
  intervalMs: number,
  loop: SchedulerLoopName,
  tick: () => Promise<number>,
  sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>,
  onLoopResult?: (loop: SchedulerLoopName, touched: number) => void,
): Promise<void> {
  while (!signal.aborted) {
    const touched = await tick();
    onLoopResult?.(loop, touched);
    if (!signal.aborted) await sleep(intervalMs, signal);
  }
}

export async function runScheduler(
  signal: AbortSignal,
  prisma: PrismaClient,
  config: SchedulerConfig,
  dependencies: SchedulerLoopDependencies = {},
): Promise<void> {
  const sleep = dependencies.sleep ?? defaultSleep;
  const common = { clock: dependencies.clock, random: dependencies.random };
  const tick = (work: () => Promise<number>) => async () => {
    const touched = await work();
    await refreshOperationalGauges(prisma, config.pendingSweepAfterSecs);
    return touched;
  };
  await Promise.all([
    runLoop(
      signal,
      config.pollIntervalMs ?? 1_000,
      'retry_due',
      tick(() => runDueRetryOnce(prisma, config, common)),
      sleep,
      dependencies.onLoopResult,
    ),
    runLoop(
      signal,
      config.leaseReaperIntervalMs ?? 10_000,
      'processing_stuck',
      tick(() => runLeaseReaperOnce(prisma, config, common)),
      sleep,
      dependencies.onLoopResult,
    ),
    runLoop(
      signal,
      config.pendingSweeperIntervalMs ?? 60_000,
      'pending_stale',
      tick(() => runPendingSweeperOnce(prisma, config, common)),
      sleep,
      dependencies.onLoopResult,
    ),
    runLoop(
      signal,
      config.cleanupIntervalMs ?? 3_600_000,
      'cleanup',
      tick(() => runCleanupOnce(prisma, config.cleanup ?? {
        batchSize: config.batchSize,
        eventRetentionDays: 30,
        outboxRetentionDays: 3,
        auditLogRetentionDays: 365,
      }, common)),
      sleep,
      dependencies.onLoopResult,
    ),
  ]);
}

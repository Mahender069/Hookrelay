import type { BulkReplayInput, DeliveryListQuery } from '@hookrelay/contracts';
import { systemClock, type Clock } from '@hookrelay/core';
import type { Prisma, PrismaClient } from '@hookrelay/database';
import { appMetrics, type Metrics } from '@hookrelay/observability';
import { AppError } from '../../errors/app-error.js';

interface Cursor {
  created_at: string;
  id: string;
}

function decodeCursor(cursor: string): Cursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof value === 'object' &&
      value !== null &&
      'created_at' in value &&
      typeof value.created_at === 'string' &&
      'id' in value &&
      typeof value.id === 'string' &&
      !Number.isNaN(Date.parse(value.created_at))
    )
      return value as Cursor;
  } catch {
    // Invalid cursors use the standard validation error response.
  }
  throw new AppError('VALIDATION_ERROR', 422, 'Invalid delivery cursor');
}

function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ created_at: row.createdAt.toISOString(), id: row.id }),
  ).toString('base64url');
}

function toDto(row: {
  publicId: string;
  event: { publicId: string };
  endpointId: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  replayCount: number;
  nextAttemptAt: Date | null;
  lastAttemptAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: row.publicId,
    event_id: row.event.publicId,
    endpoint_id: row.endpointId,
    status: row.status,
    attempt_count: row.attemptCount,
    max_attempts: row.maxAttempts,
    replay_count: row.replayCount,
    next_attempt_at: row.nextAttemptAt?.toISOString() ?? null,
    last_attempt_at: row.lastAttemptAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

export class DeliveriesService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: { defaultMaxAttempts?: number; clock?: Clock; metrics?: Metrics } = {},
  ) {}

  private now(): Date {
    return this.options.clock?.now() ?? systemClock.now();
  }

  private async getForMutation(
    tx: Prisma.TransactionClient,
    organizationId: string,
    publicId: string,
  ) {
    const row = await tx.delivery.findFirst({
      where: { organizationId, publicId },
      include: { event: { select: { publicId: true } } },
    });
    if (!row) throw new AppError('NOT_FOUND', 404, 'Delivery not found');
    return row;
  }

  private replayOutboxData(deliveryId: string, organizationId: string, at: Date) {
    return {
      organizationId,
      aggregateType: 'DELIVERY',
      aggregateId: deliveryId,
      messageType: 'DELIVERY_REQUESTED',
      payload: { delivery_id: deliveryId },
      availableAt: at,
      createdAt: at,
    } as const;
  }

  async list(organizationId: string, query: DeliveryListQuery) {
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const where: Prisma.DeliveryWhereInput = {
      organizationId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.endpoint_id ? { endpointId: query.endpoint_id } : {}),
      ...(query.event_id ? { event: { is: { publicId: query.event_id } } } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: query.from } : {}),
              ...(query.to ? { lte: query.to } : {}),
            },
          }
        : {}),
      ...(cursor
        ? {
            OR: [
              { createdAt: { lt: new Date(cursor.created_at) } },
              { createdAt: new Date(cursor.created_at), id: { lt: cursor.id } },
            ],
          }
        : {}),
    };
    const rows = await this.prisma.delivery.findMany({
      where,
      include: { event: { select: { publicId: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);
    return {
      data: pageRows.map(toDto),
      page: {
        has_more: hasMore,
        next_cursor: hasMore ? encodeCursor(pageRows[pageRows.length - 1]!) : null,
      },
    };
  }

  async getById(organizationId: string, publicId: string) {
    const row = await this.prisma.delivery.findFirst({
      where: { organizationId, publicId },
      include: { event: { select: { publicId: true } } },
    });
    if (!row) throw new AppError('NOT_FOUND', 404, 'Delivery not found');
    return toDto(row);
  }

  async listAttempts(organizationId: string, publicId: string) {
    const delivery = await this.prisma.delivery.findFirst({
      where: { organizationId, publicId },
      select: { id: true },
    });
    if (!delivery) throw new AppError('NOT_FOUND', 404, 'Delivery not found');
    const rows = await this.prisma.deliveryAttempt.findMany({
      where: { deliveryId: delivery.id },
      orderBy: { attemptNumber: 'asc' },
    });
    return rows.map((row) => ({
      attempt_number: row.attemptNumber,
      started_at: row.startedAt.toISOString(),
      finished_at: row.finishedAt?.toISOString() ?? null,
      duration_ms: row.durationMs,
      outcome: row.outcome,
      response_status_code: row.responseStatusCode,
      error_code: row.errorCode,
      error_message: row.errorMessage,
      response_body_excerpt: row.responseBodyExcerpt,
      request_url: row.requestUrl,
    }));
  }

  async replay(organizationId: string, publicId: string, actorUserId: string) {
    const now = this.now();
    return this.prisma.$transaction(async (tx) => {
      const current = await this.getForMutation(tx, organizationId, publicId);
      if (current.status !== 'FAILED' && current.status !== 'CANCELLED') {
        throw new AppError(
          'STATE_CONFLICT',
          409,
          'Only failed or cancelled deliveries can be replayed',
        );
      }
      const maxAttempts = Math.min(
        100,
        current.attemptCount + (this.options.defaultMaxAttempts ?? 8),
      );
      const changed = await tx.delivery.updateMany({
        where: {
          id: current.id,
          organizationId,
          status: { in: ['FAILED', 'CANCELLED'] },
        },
        data: {
          status: 'PENDING',
          maxAttempts,
          replayCount: { increment: 1 },
          nextAttemptAt: null,
          failedAt: null,
          lockedAt: null,
          lockedBy: null,
          leaseExpiresAt: null,
          updatedAt: now,
        },
      });
      if (changed.count !== 1) {
        throw new AppError('STATE_CONFLICT', 409, 'Delivery state changed before replay');
      }
      await tx.outboxMessage.create({
        data: this.replayOutboxData(current.id, organizationId, now),
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId,
          action: 'delivery.replay',
          targetType: 'DELIVERY',
          targetId: publicId,
          metadata: {
            previous_status: current.status,
            replay_count: current.replayCount + 1,
          },
        },
      });
      const updated = await tx.delivery.findFirstOrThrow({
        where: { id: current.id, organizationId },
        include: { event: { select: { publicId: true } } },
      });
      return toDto(updated);
    });
  }

  async cancel(organizationId: string, publicId: string, actorUserId: string) {
    const now = this.now();
    return this.prisma.$transaction(async (tx) => {
      const current = await this.getForMutation(tx, organizationId, publicId);
      if (current.status !== 'PENDING' && current.status !== 'RETRY_WAIT') {
        throw new AppError(
          'STATE_CONFLICT',
          409,
          'Only pending or retrying deliveries can be cancelled',
        );
      }
      const changed = await tx.delivery.updateMany({
        where: {
          id: current.id,
          organizationId,
          status: { in: ['PENDING', 'RETRY_WAIT'] },
        },
        data: { status: 'CANCELLED', nextAttemptAt: null, updatedAt: now },
      });
      if (changed.count !== 1) {
        throw new AppError('STATE_CONFLICT', 409, 'Delivery state changed before cancellation');
      }
      (this.options.metrics ?? appMetrics).deliveries.inc({ status: 'cancelled' });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId,
          action: 'delivery.cancel',
          targetType: 'DELIVERY',
          targetId: publicId,
          metadata: { previous_status: current.status },
        },
      });
      const updated = await tx.delivery.findFirstOrThrow({
        where: { id: current.id, organizationId },
        include: { event: { select: { publicId: true } } },
      });
      return toDto(updated);
    });
  }

  async replayFailedForEndpoint(
    organizationId: string,
    endpointId: string,
    actorUserId: string,
    input: BulkReplayInput,
  ): Promise<{ count: number }> {
    const now = this.now();
    const limit = Math.min(100, input.limit);
    return this.prisma.$transaction(async (tx) => {
      const endpoint = await tx.endpoint.findFirst({
        where: { id: endpointId, organizationId },
        select: { id: true },
      });
      if (!endpoint) throw new AppError('NOT_FOUND', 404, 'Endpoint not found');
      const rows = await tx.delivery.findMany({
        where: { organizationId, endpointId, status: 'FAILED' },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: limit,
        select: { id: true, attemptCount: true },
      });
      let count = 0;
      for (const row of rows) {
        const changed = await tx.delivery.updateMany({
          where: { id: row.id, organizationId, status: 'FAILED' },
          data: {
            status: 'PENDING',
            maxAttempts: Math.min(100, row.attemptCount + (this.options.defaultMaxAttempts ?? 8)),
            replayCount: { increment: 1 },
            nextAttemptAt: null,
            failedAt: null,
            updatedAt: now,
          },
        });
        if (changed.count !== 1) continue;
        await tx.outboxMessage.create({
          data: this.replayOutboxData(row.id, organizationId, now),
        });
        count += 1;
      }
      if (count > 0) {
        await tx.auditLog.create({
          data: {
            organizationId,
            actorUserId,
            action: 'delivery.replay',
            targetType: 'ENDPOINT',
            targetId: endpointId,
            metadata: { count, previous_status: 'FAILED' },
          },
        });
      }
      return { count };
    });
  }
}

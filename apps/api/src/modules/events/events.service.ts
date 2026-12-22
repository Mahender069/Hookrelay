import type { Env } from '@hookrelay/config';
import type { IngestEventInput, ListEventsQuery } from '@hookrelay/contracts';
import { canonicalJson, newPublicId, sha256 } from '@hookrelay/core';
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
    // Invalid cursors use the same validation response as other malformed query values.
  }
  throw new AppError('VALIDATION_ERROR', 422, 'Invalid event cursor');
}

function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ created_at: row.createdAt.toISOString(), id: row.id }),
  ).toString('base64url');
}

export class EventsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly env: Env,
    private readonly metrics: Metrics = appMetrics,
  ) {}

  async ingest(organizationId: string, input: IngestEventInput, idempotencyKey?: string) {
    const payload: Prisma.InputJsonObject = {
      event_type: input.event_type,
      data: input.data as Prisma.InputJsonObject,
      ...(input.source_id === undefined ? {} : { source_id: input.source_id }),
    };
    const bytes = Buffer.byteLength(canonicalJson(payload), 'utf8');
    if (bytes > this.env.MAX_EVENT_BYTES) {
      this.metrics.eventsIngested.inc({ result: 'rejected' });
      throw new AppError(
        'PAYLOAD_TOO_LARGE',
        413,
        'Event payload exceeds the configured size limit',
      );
    }

    const requestHash = idempotencyKey ? sha256(canonicalJson(payload)) : undefined;
    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          if (idempotencyKey && requestHash) {
            const existing = await tx.idempotencyKey.findUnique({
              where: { organizationId_key: { organizationId, key: idempotencyKey } },
            });
            if (existing && existing.expiresAt > new Date()) {
              if (existing.requestHash !== requestHash) {
                throw new AppError(
                  'IDEMPOTENCY_KEY_REUSED',
                  409,
                  'Idempotency key was used with a different request',
                );
              }
              if (existing.eventId) {
                const event = await tx.event.findFirst({
                  where: { id: existing.eventId, organizationId },
                });
                if (event) return { event, duplicate: true };
              }
            }
            if (existing) {
              // deleteMany avoids a race where two requests both observe the expired row.
              await tx.idempotencyKey.deleteMany({
                where: { organizationId, key: idempotencyKey, expiresAt: { lte: new Date() } },
              });
            }
            await tx.idempotencyKey.create({
              data: {
                organizationId,
                key: idempotencyKey,
                requestHash,
                expiresAt: new Date(Date.now() + this.env.IDEMPOTENCY_TTL_HOURS * 60 * 60 * 1000),
              },
            });
          }

          const event = await tx.event.create({
            data: {
              organizationId,
              publicId: newPublicId('evt'),
              eventType: input.event_type,
              payload,
              sourceId: input.source_id,
            },
          });
          const endpoints = await tx.endpoint.findMany({
            where: {
              organizationId,
              isActive: true,
              subscriptions: { some: { eventType: input.event_type } },
            },
            select: { id: true },
          });
          for (const endpoint of endpoints) {
            const delivery = await tx.delivery.create({
              data: {
                organizationId,
                eventId: event.id,
                endpointId: endpoint.id,
                publicId: newPublicId('dlv'),
                maxAttempts: this.env.DEFAULT_MAX_ATTEMPTS,
              },
            });
            await tx.outboxMessage.create({
              data: {
                organizationId,
                aggregateType: 'DELIVERY',
                aggregateId: delivery.id,
                messageType: 'DELIVERY_REQUESTED',
                payload: { delivery_id: delivery.id },
              },
            });
          }
          if (idempotencyKey) {
            await tx.idempotencyKey.update({
              where: { organizationId_key: { organizationId, key: idempotencyKey } },
              data: { eventId: event.id },
            });
          }
          return { event, duplicate: false };
        },
        { isolationLevel: 'ReadCommitted' },
      );
      this.metrics.eventsIngested.inc({ result: result.duplicate ? 'duplicate' : 'accepted' });
      return result;
    } catch (error) {
      // A concurrent insert waits on the unique index; after the winner commits, read its result.
      if (
        idempotencyKey &&
        requestHash &&
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.idempotencyKey.findUnique({
          where: { organizationId_key: { organizationId, key: idempotencyKey } },
        });
        if (existing && existing.expiresAt > new Date()) {
          if (existing.requestHash !== requestHash) {
            throw new AppError(
              'IDEMPOTENCY_KEY_REUSED',
              409,
              'Idempotency key was used with a different request',
            );
          }
          if (existing.eventId) {
            const event = await this.prisma.event.findFirst({
              where: { id: existing.eventId, organizationId },
            });
            if (event) return { event, duplicate: true };
          }
        }
      }
      if (error instanceof AppError) this.metrics.eventsIngested.inc({ result: 'rejected' });
      throw error;
    }
  }

  async list(organizationId: string, query: ListEventsQuery) {
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const where: Prisma.EventWhereInput = {
      organizationId,
      ...(query.event_type ? { eventType: query.event_type } : {}),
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
    const rows = await this.prisma.event.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit).map((row) => ({
      id: row.publicId,
      event_type: row.eventType,
      data: (row.payload as { data: unknown }).data,
      source_id: row.sourceId,
      created_at: row.createdAt.toISOString(),
    }));
    return {
      data,
      page: {
        has_more: hasMore,
        next_cursor: hasMore ? encodeCursor(rows[query.limit - 1]!) : null,
      },
    };
  }

  async getById(organizationId: string, publicId: string) {
    const row = await this.prisma.event.findFirst({
      where: { organizationId, publicId },
      include: { deliveries: { select: { status: true } } },
    });
    if (!row) throw new AppError('NOT_FOUND', 404, 'Event not found');
    const summary = {
      pending: 0,
      processing: 0,
      retry_wait: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const delivery of row.deliveries) {
      const key = delivery.status.toLowerCase() as keyof typeof summary;
      summary[key] += 1;
    }
    return {
      id: row.publicId,
      event_type: row.eventType,
      data: (row.payload as { data: unknown }).data,
      source_id: row.sourceId,
      created_at: row.createdAt.toISOString(),
      deliveries: summary,
    };
  }
}

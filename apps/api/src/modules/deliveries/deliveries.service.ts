import type { DeliveryListQuery } from '@hookrelay/contracts';
import type { Prisma, PrismaClient } from '@hookrelay/database';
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
  constructor(private readonly prisma: PrismaClient) {}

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
}

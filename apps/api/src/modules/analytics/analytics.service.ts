import { systemClock, type Clock } from '@hookrelay/core';
import type { Prisma, PrismaClient } from '@hookrelay/database';
import type {
  AnalyticsOverviewQuery,
  AnalyticsTimeseriesQuery,
} from '@hookrelay/contracts';
import { AppError } from '../../errors/app-error.js';

type DeliveryKey = 'succeeded' | 'failed' | 'pending' | 'processing' | 'retry_wait' | 'cancelled';

const BUCKET_MS = {
  minute: 60 * 1000,
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
} as const;

function emptyDeliveries(): Record<DeliveryKey, number> {
  return {
    succeeded: 0,
    failed: 0,
    pending: 0,
    processing: 0,
    retry_wait: 0,
    cancelled: 0,
  };
}

function statusKey(status: string): DeliveryKey {
  return status.toLowerCase() as DeliveryKey;
}

function rangeFromQuery(query: { from?: Date; to?: Date }, now: Date): { from: Date; to: Date } {
  const to = query.to ?? now;
  const from = query.from ?? new Date(to.getTime() - 24 * 60 * 60 * 1000);
  return { from, to };
}

function percentile95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index] ?? null;
}

function floorToBucket(date: Date, bucket: keyof typeof BUCKET_MS): Date {
  const size = BUCKET_MS[bucket];
  return new Date(Math.floor(date.getTime() / size) * size);
}

function bucketKey(date: Date): string {
  return date.toISOString();
}

function bucketCount(from: Date, to: Date, bucket: keyof typeof BUCKET_MS): number {
  if (from.getTime() === to.getTime()) return 0;
  const first = floorToBucket(from, bucket).getTime();
  const last = floorToBucket(new Date(to.getTime() - 1), bucket).getTime();
  return Math.floor((last - first) / BUCKET_MS[bucket]) + 1;
}

export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: { clock?: Clock } = {},
  ) {}

  private now(): Date {
    return this.options.clock?.now() ?? systemClock.now();
  }

  async overview(organizationId: string, query: AnalyticsOverviewQuery) {
    const range = rangeFromQuery(query, this.now());
    const createdAt: Prisma.DateTimeFilter = { gte: range.from, lte: range.to };

    const [eventsReceived, groupedDeliveries, attempts, failedDeliveries] = await Promise.all([
      this.prisma.event.count({ where: { organizationId, createdAt } }),
      this.prisma.delivery.groupBy({
        by: ['status'],
        where: { organizationId, createdAt },
        _count: { _all: true },
      }),
      this.prisma.deliveryAttempt.findMany({
        where: {
          startedAt: createdAt,
          finishedAt: { not: null },
          durationMs: { not: null },
          delivery: { organizationId },
        },
        select: { durationMs: true },
      }),
      this.prisma.delivery.findMany({
        where: { organizationId, failedAt: createdAt },
        include: {
          event: { select: { publicId: true } },
          attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 },
        },
        orderBy: [{ failedAt: 'desc' }, { id: 'desc' }],
        take: 10,
      }),
    ]);

    const deliveries = emptyDeliveries();
    for (const row of groupedDeliveries) {
      deliveries[statusKey(row.status)] = row._count._all;
    }

    const durations = attempts.flatMap((attempt) =>
      attempt.durationMs === null ? [] : [attempt.durationMs],
    );
    const terminal = deliveries.succeeded + deliveries.failed;
    const recentFailures = failedDeliveries.map((delivery) => {
      const attempt = delivery.attempts[0];
      return {
        delivery_id: delivery.publicId,
        event_id: delivery.event.publicId,
        endpoint_id: delivery.endpointId,
        attempt_number: attempt?.attemptNumber ?? null,
        response_status_code: attempt?.responseStatusCode ?? null,
        error_code: attempt?.errorCode ?? null,
        error_message: attempt?.errorMessage ?? null,
        failed_at: delivery.failedAt?.toISOString() ?? delivery.updatedAt.toISOString(),
      };
    });

    return {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      events_received: eventsReceived,
      deliveries,
      success_rate: terminal === 0 ? null : deliveries.succeeded / terminal,
      avg_delivery_latency_ms:
        durations.length === 0
          ? null
          : Math.round(durations.reduce((sum, duration) => sum + duration, 0) / durations.length),
      p95_delivery_latency_ms: percentile95(durations),
      recent_failures: recentFailures,
    };
  }

  async timeseries(organizationId: string, query: AnalyticsTimeseriesQuery) {
    const range = rangeFromQuery(query, this.now());
    const bucket = query.bucket ?? 'hour';
    const count = bucketCount(range.from, range.to, bucket);
    if (count > 1000) {
      throw new AppError(
        'VALIDATION_ERROR',
        422,
        'The analytics range contains too many buckets; reduce the date range or use a larger bucket',
      );
    }

    const createdAt: Prisma.DateTimeFilter = { gte: range.from, lte: range.to };
    const [events, deliveries] = await Promise.all([
      this.prisma.event.findMany({
        where: { organizationId, createdAt },
        select: { createdAt: true },
      }),
      this.prisma.delivery.findMany({
        where: {
          organizationId,
          createdAt,
          ...(query.endpoint_id ? { endpointId: query.endpoint_id } : {}),
        },
        select: { createdAt: true, status: true },
      }),
    ]);

    const series = new Map<
      string,
      { bucket_start: string; events_received: number } & Record<DeliveryKey, number>
    >();
    for (let cursor = floorToBucket(range.from, bucket); cursor.getTime() < range.to.getTime(); ) {
      const start = cursor;
      const key = bucketKey(start);
      series.set(key, {
        bucket_start: key,
        events_received: 0,
        ...emptyDeliveries(),
      });
      cursor = new Date(cursor.getTime() + BUCKET_MS[bucket]);
    }

    for (const event of events) {
      const row = series.get(bucketKey(floorToBucket(event.createdAt, bucket)));
      if (row) row.events_received += 1;
    }
    for (const delivery of deliveries) {
      const row = series.get(bucketKey(floorToBucket(delivery.createdAt, bucket)));
      if (row) row[statusKey(delivery.status)] += 1;
    }

    return {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      bucket,
      series: [...series.values()],
    };
  }
}

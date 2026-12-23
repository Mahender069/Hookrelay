import { appMetrics } from '@hookrelay/observability';
import type { PrismaClient } from '@hookrelay/database';

/** Refreshes DB-backed gauges from the scheduler process, keeping scrape handlers cheap. */
export async function refreshOperationalGauges(
  prisma: PrismaClient,
  pendingSweepAfterSecs: number,
): Promise<void> {
  try {
    const [outbox, retry, processing, pending] = await Promise.all([
      prisma.$queryRaw<Array<{ count: bigint; age: number | null }>>`
        SELECT count(*)::bigint AS count,
               COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at))), 0)::float8 AS age
        FROM outbox_messages WHERE published_at IS NULL
      `,
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*)::bigint AS count FROM deliveries
        WHERE status = 'RETRY_WAIT' AND next_attempt_at <= now()
      `,
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*)::bigint AS count FROM deliveries
        WHERE status = 'PROCESSING' AND lease_expires_at < now()
      `,
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT count(*)::bigint AS count FROM deliveries
        WHERE status = 'PENDING'
          AND updated_at < now() - make_interval(secs => ${pendingSweepAfterSecs})
      `,
    ]);
    appMetrics.outboxPending.set(Number(outbox[0]?.count ?? 0));
    appMetrics.outboxOldestAge.set(Number(outbox[0]?.age ?? 0));
    appMetrics.retryDue.set(Number(retry[0]?.count ?? 0));
    appMetrics.processingStuck.set(Number(processing[0]?.count ?? 0));
    appMetrics.pendingStale.set(Number(pending[0]?.count ?? 0));
  } catch {
    // Metrics are diagnostic and must never stop recovery loops when the database is unhealthy.
  }
}

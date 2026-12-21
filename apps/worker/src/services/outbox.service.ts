import { randomUUID } from 'node:crypto';
import type { Env } from '@hookrelay/config';
import type { DeliveryRequestedMessage } from '@hookrelay/contracts';
import { deliveryRequestedSchema } from '@hookrelay/contracts';
import { Prisma, type PrismaClient } from '@hookrelay/database';
import type { ConfirmChannel } from 'amqplib';
import { DELIVERY_EXCHANGE, DELIVERY_ROUTING_KEY } from '../queues/topology.js';

interface OutboxRow {
  id: string;
  aggregateType: string;
  aggregateId: string;
  messageType: string;
  payload: unknown;
  createdAt: Date;
  publishAttempts: number;
}

async function claimBatch(
  prisma: PrismaClient,
  batchSize: number,
  claimTtlMs: number,
  lockToken: string,
) {
  const ttlSeconds = Math.max(1, Math.ceil(claimTtlMs / 1000));
  return prisma.$queryRaw<OutboxRow[]>`
    WITH claimed AS (
      SELECT id FROM outbox_messages
      WHERE published_at IS NULL
        AND available_at <= now()
        AND (locked_at IS NULL OR locked_at < now() - make_interval(secs => ${ttlSeconds}))
      ORDER BY available_at, created_at
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE outbox_messages o
    SET locked_at = now(), lock_token = ${lockToken}::uuid, publish_attempts = o.publish_attempts + 1
    FROM claimed WHERE o.id = claimed.id
    RETURNING o.id, o.aggregate_type AS "aggregateType", o.aggregate_id AS "aggregateId",
              o.message_type AS "messageType", o.payload, o.created_at AS "createdAt",
              o.publish_attempts AS "publishAttempts"
  `;
}

async function waitForConfirms(channel: ConfirmChannel): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      channel.waitForConfirms(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('RabbitMQ publisher confirm timed out')), 15_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function publishOutboxBatch(
  prisma: PrismaClient,
  channel: ConfirmChannel,
  env: Env,
): Promise<number> {
  const lockToken = randomUUID();
  const rows = await claimBatch(prisma, env.OUTBOX_BATCH_SIZE, env.OUTBOX_CLAIM_TTL_MS, lockToken);
  if (rows.length === 0) return 0;
  const ids = Prisma.join(rows.map((row) => Prisma.sql`${row.id}::uuid`));

  try {
    for (const row of rows) {
      if (row.aggregateType !== 'DELIVERY' || row.messageType !== 'DELIVERY_REQUESTED') {
        throw new Error(`Unsupported outbox message ${row.messageType}`);
      }
      const payload = row.payload as { delivery_id?: unknown };
      const parsed = deliveryRequestedSchema.parse({
        message_id: row.id,
        message_type: 'DELIVERY_REQUESTED',
        delivery_id: payload.delivery_id,
        created_at: row.createdAt.toISOString(),
      });
      channel.publish(
        DELIVERY_EXCHANGE,
        DELIVERY_ROUTING_KEY,
        Buffer.from(JSON.stringify(parsed satisfies DeliveryRequestedMessage)),
        { persistent: true, messageId: row.id, contentType: 'application/json' },
      );
    }
    await waitForConfirms(channel);
    await prisma.$executeRaw`
      UPDATE outbox_messages
      SET published_at = now(), locked_at = NULL, lock_token = NULL
      WHERE id IN (${ids}) AND lock_token = ${lockToken}::uuid
    `;
    return rows.length;
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'publisher error';
    const maxPublishAttempts = Math.max(...rows.map((row) => row.publishAttempts));
    const delaySeconds = Math.min(300, 2 ** Math.min(8, Math.max(0, maxPublishAttempts - 1)));
    await prisma.$executeRaw`
      UPDATE outbox_messages
      SET locked_at = NULL, lock_token = NULL, last_error = ${message},
          available_at = now() + make_interval(secs => ${delaySeconds})
      WHERE id IN (${ids}) AND lock_token = ${lockToken}::uuid
    `;
    throw error;
  }
}

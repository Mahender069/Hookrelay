import { randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptSecret, generateSigningSecret, newPublicId } from '@hookrelay/core';
import {
  runDueRetryOnce,
  runLeaseReaperOnce,
  runPendingSweeperOnce,
} from '../../apps/worker/src/services/scheduler.service.js';
import { resetDb, testPrisma } from './helpers/db.js';
import { createOrgWithUser } from './helpers/factories.js';

const encryptionKey = randomBytes(32).toString('base64');
const schedulerConfig = {
  batchSize: 10,
  pendingSweepAfterSecs: 300,
  retryBaseDelayMs: 5_000,
  retryMaxDelayMs: 60_000,
};

async function createDelivery(organizationId: string, suffix: string) {
  const event = await testPrisma.event.create({
    data: {
      organizationId,
      publicId: newPublicId('evt'),
      eventType: `scheduler.${suffix}`,
      payload: { event_type: `scheduler.${suffix}`, data: {} },
    },
  });
  const endpoint = await testPrisma.endpoint.create({
    data: {
      organizationId,
      name: `Scheduler ${suffix}`,
      url: 'https://receiver.example/hook',
      signingSecretCiphertext: encryptSecret(generateSigningSecret(), encryptionKey, 'v1')
        .ciphertext,
      secretKeyVersion: 'v1',
    },
  });
  return testPrisma.delivery.create({
    data: {
      organizationId,
      eventId: event.id,
      endpointId: endpoint.id,
      publicId: newPublicId('dlv'),
    },
  });
}

describe('scheduler SQL recovery loops (integration)', () => {
  beforeEach(resetDb);
  afterAll(async () => testPrisma.$disconnect());

  it('moves due RETRY_WAIT work to PENDING and inserts its outbox row in one transaction', async () => {
    const actor = await createOrgWithUser();
    const now = new Date();
    const delivery = await createDelivery(actor.organizationId, 'due');
    await testPrisma.delivery.update({
      where: { id: delivery.id },
      data: { status: 'RETRY_WAIT', nextAttemptAt: new Date(now.getTime() - 1_000) },
    });

    expect(await runDueRetryOnce(testPrisma, schedulerConfig, { clock: { now: () => now } })).toBe(
      1,
    );
    const updated = await testPrisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(updated.status).toBe('PENDING');
    expect(updated.nextAttemptAt).toBeNull();
    expect(await testPrisma.outboxMessage.count({ where: { aggregateId: delivery.id } })).toBe(1);
  });

  it('turns an expired PROCESSING lease into a synthetic attempt and RETRY_WAIT', async () => {
    const actor = await createOrgWithUser();
    const now = new Date();
    const delivery = await createDelivery(actor.organizationId, 'lease');
    await testPrisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: 'PROCESSING',
        attemptCount: 1,
        maxAttempts: 3,
        lockedAt: new Date(now.getTime() - 20_000),
        lockedBy: 'dead-worker',
        leaseExpiresAt: new Date(now.getTime() - 1_000),
      },
    });

    expect(
      await runLeaseReaperOnce(testPrisma, schedulerConfig, {
        clock: { now: () => now },
        random: () => 0.5,
      }),
    ).toBe(1);
    const updated = await testPrisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(updated.status).toBe('RETRY_WAIT');
    expect(updated.lockedBy).toBeNull();
    const attempt = await testPrisma.deliveryAttempt.findUnique({
      where: { deliveryId_attemptNumber: { deliveryId: delivery.id, attemptNumber: 1 } },
    });
    expect(attempt?.errorCode).toBe('LEASE_EXPIRED');
  });

  it('re-enqueues an old PENDING delivery with no unpublished outbox message', async () => {
    const actor = await createOrgWithUser();
    const now = new Date();
    const delivery = await createDelivery(actor.organizationId, 'sweeper');
    await testPrisma.$executeRaw`
      UPDATE deliveries
      SET updated_at = ${new Date(now.getTime() - 301_000)}
      WHERE id = ${delivery.id}::uuid
    `;

    expect(
      await runPendingSweeperOnce(testPrisma, schedulerConfig, { clock: { now: () => now } }),
    ).toBe(1);
    const updated = await testPrisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(updated.status).toBe('PENDING');
    expect(updated.updatedAt.getTime()).toBe(now.getTime());
    expect(await testPrisma.outboxMessage.count({ where: { aggregateId: delivery.id } })).toBe(1);
  });
});

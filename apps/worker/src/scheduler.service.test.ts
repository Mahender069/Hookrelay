import { describe, expect, it, vi } from 'vitest';
import {
  runDueRetryOnce,
  runLeaseReaperOnce,
  runPendingSweeperOnce,
} from './services/scheduler.service.js';

const now = new Date('2026-01-01T00:00:00.000Z');
const config = {
  batchSize: 10,
  pendingSweepAfterSecs: 300,
  retryBaseDelayMs: 5_000,
  retryMaxDelayMs: 60_000,
};

function transactionPrisma(tx: Record<string, unknown>) {
  return {
    $transaction: vi.fn(async (callback: (value: Record<string, unknown>) => unknown) =>
      callback(tx),
    ),
  };
}

describe('scheduler failure recovery loops', () => {
  it('turns a due retry into PENDING and recreates its outbox work atomically', async () => {
    const outboxCreate = vi.fn();
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'delivery-1', organizationId: 'org-1' }]),
      outboxMessage: { create: outboxCreate },
    };

    const touched = await runDueRetryOnce(transactionPrisma(tx) as never, config, {
      clock: { now: () => now },
    });

    expect(touched).toBe(1);
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        aggregateId: 'delivery-1',
        aggregateType: 'DELIVERY',
        messageType: 'DELIVERY_REQUESTED',
        payload: { delivery_id: 'delivery-1' },
      }),
    });
  });

  it('records LEASE_EXPIRED and schedules a retry when a consumer died mid-request', async () => {
    const attemptCreate = vi.fn();
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          id: 'delivery-1',
          attemptCount: 1,
          maxAttempts: 3,
          endpointUrl: 'https://receiver.example/hook',
        },
      ]),
      delivery: { updateMany },
      deliveryAttempt: { create: attemptCreate },
    };

    const touched = await runLeaseReaperOnce(transactionPrisma(tx) as never, config, {
      clock: { now: () => now },
      random: () => 0.5,
    });

    expect(touched).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'delivery-1', status: 'PROCESSING' }),
      data: expect.objectContaining({ status: 'RETRY_WAIT' }),
    });
    expect(attemptCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        deliveryId: 'delivery-1',
        attemptNumber: 1,
        outcome: 'RETRYABLE_FAILURE',
        errorCode: 'LEASE_EXPIRED',
      }),
    });
  });

  it('re-enqueues stale PENDING work when the broker lost the message', async () => {
    const outboxCreate = vi.fn();
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'delivery-1', organizationId: 'org-1' }]),
      delivery: { updateMany },
      outboxMessage: { create: outboxCreate },
    };

    const touched = await runPendingSweeperOnce(transactionPrisma(tx) as never, config, {
      clock: { now: () => now },
    });

    expect(touched).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'delivery-1', status: 'PENDING' },
      data: { updatedAt: now },
    });
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ aggregateId: 'delivery-1', organizationId: 'org-1' }),
    });
  });
});

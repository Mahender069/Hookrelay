import type { Env } from '@hookrelay/config';
import {
  decideNext,
  decryptSecret,
  signPayload,
  systemClock,
  systemRng,
  type Clock,
  type Rng,
} from '@hookrelay/core';
import { Prisma, type PrismaClient } from '@hookrelay/database';
import { appMetrics, type Metrics } from '@hookrelay/observability';
import type { DnsResolver } from '@hookrelay/core';
import { sendWebhook, type HttpAttemptResult } from './http-delivery.service.js';

interface ClaimedDelivery {
  id: string;
  organizationId: string;
  attemptCount: number;
}

interface CompleteAttemptInput {
  deliveryId: string;
  organizationId: string;
  attemptCount: number;
  result: HttpAttemptResult;
  requestHeaders: Record<string, string>;
  startedAt: Date;
  finishedAt: Date;
  decision: ReturnType<typeof decideNext>;
}

export class DeliveryService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly env: Env,
    private readonly workerId: string,
    private readonly resolveDns?: DnsResolver,
    private readonly clock: Clock = systemClock,
    private readonly random: Rng = systemRng,
    private readonly metrics: Metrics = appMetrics,
  ) {}

  async process(deliveryId: string): Promise<boolean> {
    const leaseSeconds = Math.ceil(
      (this.env.MAX_ENDPOINT_TIMEOUT_MS + this.env.DELIVERY_LEASE_SLACK_MS) / 1000,
    );
    const claimedAt = this.clock.now();
    const leaseExpiresAt = new Date(claimedAt.getTime() + leaseSeconds * 1_000);
    const claimed = await this.prisma.$queryRaw<ClaimedDelivery[]>`
      UPDATE deliveries
      SET status = 'PROCESSING', attempt_count = attempt_count + 1, locked_at = ${claimedAt},
          locked_by = ${this.workerId}, lease_expires_at = ${leaseExpiresAt},
          next_attempt_at = NULL, updated_at = ${claimedAt}
      WHERE id = ${deliveryId}::uuid AND status = 'PENDING'
      RETURNING id, organization_id AS "organizationId", attempt_count AS "attemptCount"
    `;
    const delivery = claimed[0];
    if (!delivery) return false;

    const context = await this.prisma.delivery.findFirst({
      where: { id: delivery.id, organizationId: delivery.organizationId },
      include: { event: true, endpoint: true },
    });
    if (!context) throw new Error('Claimed delivery context disappeared');
    if (!context.endpoint.isActive) {
      const result = await this.prisma.delivery.updateMany({
        where: {
          id: context.id,
          organizationId: context.organizationId,
          status: 'PROCESSING',
          lockedBy: this.workerId,
        },
        data: {
          status: 'CANCELLED',
          lockedAt: null,
          lockedBy: null,
          leaseExpiresAt: null,
          updatedAt: this.clock.now(),
        },
      });
      if (result.count !== 1)
        throw new Error('Delivery lease lost while cancelling disabled endpoint');
      this.metrics.deliveries.inc({ status: 'cancelled' });
      return true;
    }

    const startedAt = this.clock.now();
    const signingSecret = decryptSecret(
      context.endpoint.signingSecretCiphertext,
      this.env.ENDPOINT_SECRET_ENCRYPTION_KEY,
    );
    const eventPayload = context.event.payload as { data: unknown };
    const body = JSON.stringify({
      id: context.event.publicId,
      type: context.event.eventType,
      created_at: context.event.createdAt.toISOString(),
      data: eventPayload.data,
    });
    const timestamp = Math.floor(startedAt.getTime() / 1000);
    const requestHeaders = {
      'content-type': 'application/json',
      'user-agent': 'HookRelay/1.0',
      'x-hookrelay-event-id': context.event.publicId,
      'x-hookrelay-delivery-id': context.publicId,
      'x-hookrelay-attempt': String(delivery.attemptCount),
      'x-hookrelay-timestamp': String(timestamp),
      'x-hookrelay-signature': signPayload(signingSecret, timestamp, body),
    };
    const result = await sendWebhook({
      url: context.endpoint.url,
      timeoutMs: context.endpoint.timeoutMs,
      body,
      headers: requestHeaders,
      allowPrivate: this.env.SSRF_ALLOW_PRIVATE,
      responseExcerptMaxBytes: this.env.RESPONSE_EXCERPT_MAX_BYTES,
      resolveDns: this.resolveDns,
      clock: this.clock,
    });
    const finishedAt = this.clock.now();
    const decision = decideNext({
      outcome: result.outcome,
      statusCode: result.statusCode ?? undefined,
      errorCode: result.errorCode,
      retryAfter: result.responseHeaders['retry-after'],
      attemptCount: delivery.attemptCount,
      maxAttempts: context.maxAttempts,
      now: finishedAt,
      random: this.random,
      config: {
        baseDelayMs: this.env.RETRY_BASE_DELAY_MS,
        maxDelayMs: this.env.RETRY_MAX_DELAY_MS,
      },
    });

    await this.completeAttempt({
      deliveryId: context.id,
      organizationId: context.organizationId,
      attemptCount: delivery.attemptCount,
      result,
      requestHeaders,
      startedAt,
      finishedAt,
      decision,
    });
    return true;
  }

  async completeAttempt(input: CompleteAttemptInput): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
      await tx.deliveryAttempt.create({
        data: {
          deliveryId: input.deliveryId,
          attemptNumber: input.attemptCount,
          requestUrl: input.result.requestUrl,
          requestHeaders: {
            'content-type': input.requestHeaders['content-type'],
            'user-agent': input.requestHeaders['user-agent'],
            'x-hookrelay-event-id': input.requestHeaders['x-hookrelay-event-id'],
            'x-hookrelay-delivery-id': input.requestHeaders['x-hookrelay-delivery-id'],
            'x-hookrelay-attempt': input.requestHeaders['x-hookrelay-attempt'],
          },
          responseStatusCode: input.result.statusCode,
          responseHeaders: input.result.responseHeaders as Prisma.InputJsonObject,
          responseBodyExcerpt: input.result.responseBodyExcerpt,
          errorCode: input.result.errorCode,
          errorMessage: input.result.errorMessage,
          durationMs: input.result.durationMs,
          outcome: input.result.outcome,
          startedAt: input.startedAt,
          finishedAt: input.finishedAt,
        },
      });
      const updated = await tx.delivery.updateMany({
        where: {
          id: input.deliveryId,
          organizationId: input.organizationId,
          status: 'PROCESSING',
          lockedBy: this.workerId,
        },
        data: {
          status: input.decision.status,
          lastAttemptAt: input.finishedAt,
          nextAttemptAt: input.decision.nextAttemptAt,
          ...(input.decision.status === 'SUCCEEDED' ? { succeededAt: input.finishedAt } : {}),
          ...(input.decision.status === 'FAILED' ? { failedAt: input.finishedAt } : {}),
          lockedAt: null,
          lockedBy: null,
          leaseExpiresAt: null,
          updatedAt: input.finishedAt,
        },
      });
      if (updated.count !== 1) throw new Error('Delivery lease lost before attempt completion');
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('lease lost')) {
        this.metrics.leaseLost.inc();
      }
      throw error;
    }
    this.metrics.deliveryAttempts.inc({
      outcome: input.result.outcome,
      error_code: input.result.errorCode ?? 'none',
    });
    this.metrics.deliveryDuration.observe(
      { outcome: input.result.outcome },
      input.result.durationMs / 1_000,
    );
    if (input.decision.status === 'SUCCEEDED' || input.decision.status === 'FAILED') {
      this.metrics.deliveries.inc({ status: input.decision.status.toLowerCase() });
    }
  }
}

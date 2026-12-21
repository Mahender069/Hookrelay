import type { Env } from '@hookrelay/config';
import { decryptSecret, signPayload } from '@hookrelay/core';
import { Prisma, type PrismaClient } from '@hookrelay/database';
import type { DnsResolver } from '@hookrelay/core';
import { sendWebhook } from './http-delivery.service.js';

interface ClaimedDelivery {
  id: string;
  organizationId: string;
  attemptCount: number;
}

export class DeliveryService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly env: Env,
    private readonly workerId: string,
    private readonly resolveDns?: DnsResolver,
  ) {}

  async process(deliveryId: string): Promise<boolean> {
    const leaseSeconds = Math.ceil(
      (this.env.MAX_ENDPOINT_TIMEOUT_MS + this.env.DELIVERY_LEASE_SLACK_MS) / 1000,
    );
    const claimed = await this.prisma.$queryRaw<ClaimedDelivery[]>`
      UPDATE deliveries
      SET status = 'PROCESSING', attempt_count = attempt_count + 1, locked_at = now(),
          locked_by = ${this.workerId}, lease_expires_at = now() + make_interval(secs => ${leaseSeconds}),
          next_attempt_at = NULL, updated_at = now()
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
        data: { status: 'CANCELLED', lockedAt: null, lockedBy: null, leaseExpiresAt: null },
      });
      if (result.count !== 1)
        throw new Error('Delivery lease lost while cancelling disabled endpoint');
      return true;
    }

    const startedAt = new Date();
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
    const timestamp = Math.floor(Date.now() / 1000);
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
    });
    const finishedAt = new Date();
    const finalStatus = result.outcome === 'SUCCEEDED' ? 'SUCCEEDED' : 'FAILED';

    await this.prisma.$transaction(async (tx) => {
      await tx.deliveryAttempt.create({
        data: {
          deliveryId: context.id,
          attemptNumber: delivery.attemptCount,
          requestUrl: result.requestUrl,
          requestHeaders: {
            'content-type': requestHeaders['content-type'],
            'user-agent': requestHeaders['user-agent'],
            'x-hookrelay-event-id': context.event.publicId,
            'x-hookrelay-delivery-id': context.publicId,
            'x-hookrelay-attempt': requestHeaders['x-hookrelay-attempt'],
          },
          responseStatusCode: result.statusCode,
          responseHeaders: result.responseHeaders as Prisma.InputJsonObject,
          responseBodyExcerpt: result.responseBodyExcerpt,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
          durationMs: result.durationMs,
          outcome: result.outcome,
          startedAt,
          finishedAt,
        },
      });
      const updated = await tx.delivery.updateMany({
        where: {
          id: context.id,
          organizationId: context.organizationId,
          status: 'PROCESSING',
          lockedBy: this.workerId,
        },
        data: {
          status: finalStatus,
          lastAttemptAt: finishedAt,
          ...(finalStatus === 'SUCCEEDED' ? { succeededAt: finishedAt } : { failedAt: finishedAt }),
          lockedAt: null,
          lockedBy: null,
          leaseExpiresAt: null,
        },
      });
      if (updated.count !== 1) throw new Error('Delivery lease lost before attempt completion');
    });
    return true;
  }
}

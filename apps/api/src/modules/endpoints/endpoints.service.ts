import type { Env } from '@hookrelay/config';
import type {
  CreateEndpointInput,
  ListEndpointsQuery,
  ReplaceSubscriptionsInput,
  UpdateEndpointInput,
} from '@hookrelay/contracts';
import {
  encryptSecret,
  generateSigningSecret,
  validateEndpointUrl,
  type DnsResolver,
} from '@hookrelay/core';
import type { DeliveryStatus, PrismaClient } from '@hookrelay/database';
import { AppError } from '../../errors/app-error.js';

export interface EndpointDto {
  id: string;
  name: string;
  url: string;
  is_active: boolean;
  timeout_ms: number;
  subscriptions: string[];
  created_at: string;
  updated_at: string;
  disabled_at: string | null;
}

export interface EndpointWithSecretDto extends EndpointDto {
  signing_secret: string;
}

export interface EndpointHealthDto {
  pending: number;
  processing: number;
  retry_wait: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export interface EndpointDetailDto extends EndpointDto {
  health: EndpointHealthDto;
}

export interface RotateSecretDto {
  id: string;
  signing_secret: string;
  secret_key_version: string;
}

function toEndpointDto(row: {
  id: string;
  name: string;
  url: string;
  isActive: boolean;
  timeoutMs: number;
  createdAt: Date;
  updatedAt: Date;
  disabledAt: Date | null;
  subscriptions: { eventType: string }[];
}): EndpointDto {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    is_active: row.isActive,
    timeout_ms: row.timeoutMs,
    subscriptions: row.subscriptions.map((s) => s.eventType),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    disabled_at: row.disabledAt ? row.disabledAt.toISOString() : null,
  };
}

export class EndpointsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly env: Env,
    private readonly resolveDns: DnsResolver,
  ) {}

  private async assertSafeUrl(rawUrl: string): Promise<string> {
    const check = await validateEndpointUrl(rawUrl, {
      allowPrivate: this.env.SSRF_ALLOW_PRIVATE,
      resolveDns: this.resolveDns,
    });
    if (!check.ok) {
      throw new AppError('ENDPOINT_URL_REJECTED', 422, 'Endpoint URL rejected', [
        { path: 'url', message: check.reason },
      ]);
    }
    return check.normalizedUrl;
  }

  async createEndpoint(
    organizationId: string,
    input: CreateEndpointInput,
  ): Promise<EndpointWithSecretDto> {
    const normalizedUrl = await this.assertSafeUrl(input.url);
    const signingSecret = generateSigningSecret();
    const { ciphertext, keyVersion } = encryptSecret(
      signingSecret,
      this.env.ENDPOINT_SECRET_ENCRYPTION_KEY,
      this.env.ENDPOINT_SECRET_KEY_VERSION,
    );

    const created = await this.prisma.$transaction(async (tx) => {
      return tx.endpoint.create({
        data: {
          organizationId,
          name: input.name,
          url: normalizedUrl,
          timeoutMs: input.timeout_ms,
          signingSecretCiphertext: ciphertext,
          secretKeyVersion: keyVersion,
          subscriptions: {
            create: input.subscriptions.map((eventType) => ({ eventType })),
          },
        },
        include: {
          subscriptions: { select: { eventType: true }, orderBy: { eventType: 'asc' } },
        },
      });
    });

    return {
      ...toEndpointDto(created),
      signing_secret: signingSecret,
    };
  }

  async listEndpoints(
    organizationId: string,
    query: ListEndpointsQuery,
  ): Promise<EndpointDto[]> {
    const rows = await this.prisma.endpoint.findMany({
      where: {
        organizationId,
        ...(query.is_active !== undefined ? { isActive: query.is_active } : {}),
      },
      include: {
        subscriptions: { select: { eventType: true }, orderBy: { eventType: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map(toEndpointDto);
  }

  async getEndpoint(organizationId: string, endpointId: string): Promise<EndpointDetailDto> {
    const row = await this.prisma.endpoint.findFirst({
      where: { id: endpointId, organizationId },
      include: {
        subscriptions: { select: { eventType: true }, orderBy: { eventType: 'asc' } },
      },
    });

    if (!row) {
      throw new AppError('NOT_FOUND', 404, 'Endpoint not found');
    }

    const grouped = await this.prisma.delivery.groupBy({
      by: ['status'],
      where: { endpointId, organizationId },
      _count: { _all: true },
    });

    const counts: Record<DeliveryStatus, number> = {
      PENDING: 0,
      PROCESSING: 0,
      RETRY_WAIT: 0,
      SUCCEEDED: 0,
      FAILED: 0,
      CANCELLED: 0,
    };

    for (const item of grouped) {
      counts[item.status] = item._count._all;
    }

    return {
      ...toEndpointDto(row),
      health: {
        pending: counts.PENDING,
        processing: counts.PROCESSING,
        retry_wait: counts.RETRY_WAIT,
        succeeded: counts.SUCCEEDED,
        failed: counts.FAILED,
        cancelled: counts.CANCELLED,
      },
    };
  }

  async updateEndpoint(
    organizationId: string,
    endpointId: string,
    input: UpdateEndpointInput,
  ): Promise<EndpointDto> {
    const existing = await this.prisma.endpoint.findFirst({
      where: { id: endpointId, organizationId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 404, 'Endpoint not found');
    }

    const normalizedUrl = input.url !== undefined ? await this.assertSafeUrl(input.url) : undefined;

    const updated = await this.prisma.endpoint.update({
      where: { id: endpointId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(normalizedUrl !== undefined ? { url: normalizedUrl } : {}),
        ...(input.timeout_ms !== undefined ? { timeoutMs: input.timeout_ms } : {}),
        ...(input.is_active !== undefined
          ? {
              isActive: input.is_active,
              disabledAt: input.is_active ? null : new Date(),
            }
          : {}),
      },
      include: {
        subscriptions: { select: { eventType: true }, orderBy: { eventType: 'asc' } },
      },
    });

    return toEndpointDto(updated);
  }

  async disableEndpoint(organizationId: string, endpointId: string): Promise<EndpointDto> {
    const existing = await this.prisma.endpoint.findFirst({
      where: { id: endpointId, organizationId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 404, 'Endpoint not found');
    }

    const updated = await this.prisma.endpoint.update({
      where: { id: endpointId },
      data: {
        isActive: false,
        disabledAt: new Date(),
      },
      include: {
        subscriptions: { select: { eventType: true }, orderBy: { eventType: 'asc' } },
      },
    });

    return toEndpointDto(updated);
  }

  async replaceSubscriptions(
    organizationId: string,
    endpointId: string,
    input: ReplaceSubscriptionsInput,
  ): Promise<EndpointDto> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.endpoint.findFirst({
        where: { id: endpointId, organizationId },
        select: { id: true },
      });
      if (!existing) {
        throw new AppError('NOT_FOUND', 404, 'Endpoint not found');
      }

      await tx.endpointSubscription.deleteMany({ where: { endpointId } });

      if (input.subscriptions.length > 0) {
        await tx.endpointSubscription.createMany({
          data: input.subscriptions.map((eventType) => ({ endpointId, eventType })),
        });
      }

      return tx.endpoint.findUniqueOrThrow({
        where: { id: endpointId },
        include: {
          subscriptions: { select: { eventType: true }, orderBy: { eventType: 'asc' } },
        },
      });
    });

    return toEndpointDto(updated);
  }

  async rotateSecret(
    organizationId: string,
    endpointId: string,
    actorUserId: string,
  ): Promise<RotateSecretDto> {
    const signingSecret = generateSigningSecret();
    const { ciphertext, keyVersion } = encryptSecret(
      signingSecret,
      this.env.ENDPOINT_SECRET_ENCRYPTION_KEY,
      this.env.ENDPOINT_SECRET_KEY_VERSION,
    );

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.endpoint.findFirst({
        where: { id: endpointId, organizationId },
        select: { id: true },
      });
      if (!existing) {
        throw new AppError('NOT_FOUND', 404, 'Endpoint not found');
      }

      await tx.endpoint.update({
        where: { id: endpointId },
        data: {
          signingSecretCiphertext: ciphertext,
          secretKeyVersion: keyVersion,
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId,
          action: 'endpoint.rotate_secret',
          targetType: 'endpoint',
          targetId: endpointId,
          metadata: { secret_key_version: keyVersion },
        },
      });
    });

    return {
      id: endpointId,
      signing_secret: signingSecret,
      secret_key_version: keyVersion,
    };
  }
}

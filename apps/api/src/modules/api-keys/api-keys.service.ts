import type { Env } from '@hookrelay/config';
import type { CreateApiKeyInput } from '@hookrelay/contracts';
import { generateApiKey } from '@hookrelay/core';
import type { PrismaClient } from '@hookrelay/database';
import { AppError } from '../../errors/app-error.js';

export interface ApiKeyDto {
  id: string;
  name: string;
  key_prefix: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ApiKeyWithSecretDto extends ApiKeyDto {
  key: string;
}

function toApiKeyDto(row: {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}): ApiKeyDto {
  return {
    id: row.id,
    name: row.name,
    key_prefix: row.keyPrefix,
    last_used_at: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    expires_at: row.expiresAt ? row.expiresAt.toISOString() : null,
    revoked_at: row.revokedAt ? row.revokedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}

export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly env: Env,
  ) {}

  async createApiKey(
    organizationId: string,
    input: CreateApiKeyInput,
  ): Promise<ApiKeyWithSecretDto> {
    const generated = generateApiKey(this.env.API_KEY_PEPPER);

    const created = await this.prisma.apiKey.create({
      data: {
        organizationId,
        name: input.name,
        keyPrefix: generated.keyPrefix,
        keyHash: generated.keyHash,
        expiresAt: input.expires_at ? new Date(input.expires_at) : null,
      },
    });

    return {
      ...toApiKeyDto(created),
      key: generated.fullKey,
    };
  }

  async listApiKeys(organizationId: string): Promise<ApiKeyDto[]> {
    const rows = await this.prisma.apiKey.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map(toApiKeyDto);
  }

  async revokeApiKey(
    organizationId: string,
    keyId: string,
    actorUserId: string,
  ): Promise<ApiKeyDto> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.apiKey.findFirst({
        where: { id: keyId, organizationId },
      });

      if (!existing) {
        throw new AppError('NOT_FOUND', 404, 'API key not found');
      }

      if (existing.revokedAt !== null) {
        return toApiKeyDto(existing);
      }

      const updated = await tx.apiKey.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          organizationId,
          actorUserId,
          action: 'api_key.revoke',
          targetType: 'api_key',
          targetId: existing.id,
          metadata: { key_prefix: existing.keyPrefix },
        },
      });

      return toApiKeyDto(updated);
    });
  }
}

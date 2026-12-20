import { randomBytes } from 'node:crypto';
import type {
  AddMemberInput,
  CreateOrganizationInput,
  UpdateMemberRoleInput,
} from '@hookrelay/contracts';
import type { OrganizationRole, PrismaClient } from '@hookrelay/database';
import { AppError } from '../../errors/app-error.js';

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  role: OrganizationRole;
  created_at: string;
}

export interface MemberDto {
  id: string;
  user_id: string;
  name: string;
  email: string;
  role: OrganizationRole;
  created_at: string;
}

function makeOrgSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const suffix = randomBytes(3).toString('hex');
  return `${base || 'org'}-${suffix}`;
}

export class OrganizationsService {
  constructor(private readonly prisma: PrismaClient) {}

  async createOrganization(
    userId: string,
    input: CreateOrganizationInput,
  ): Promise<OrganizationDto> {
    const slug = makeOrgSlug(input.name);
    const org = await this.prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({
        data: { name: input.name, slug },
      });
      await tx.organizationMember.create({
        data: {
          organizationId: created.id,
          userId,
          role: 'OWNER',
        },
      });
      return created;
    });

    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      role: 'OWNER',
      created_at: org.createdAt.toISOString(),
    };
  }

  async listMembers(organizationId: string): Promise<MemberDto[]> {
    const rows = await this.prisma.organizationMember.findMany({
      where: { organizationId },
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    return rows.map((row) => ({
      id: row.id,
      user_id: row.user.id,
      name: row.user.name,
      email: row.user.email,
      role: row.role,
      created_at: row.createdAt.toISOString(),
    }));
  }

  async addMember(
    organizationId: string,
    actorRole: OrganizationRole,
    input: AddMemberInput,
  ): Promise<MemberDto> {
    if (input.role === 'OWNER' && actorRole !== 'OWNER') {
      throw new AppError('FORBIDDEN', 403, 'Only an OWNER can add another OWNER');
    }

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, name: true, email: true },
    });
    if (!user) {
      throw new AppError('NOT_FOUND', 404, 'User not found');
    }

    const existing = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: { organizationId, userId: user.id },
      },
      select: { id: true },
    });
    if (existing) {
      throw new AppError('STATE_CONFLICT', 409, 'User is already a member of this organization');
    }

    const created = await this.prisma.organizationMember.create({
      data: {
        organizationId,
        userId: user.id,
        role: input.role,
      },
    });

    return {
      id: created.id,
      user_id: user.id,
      name: user.name,
      email: user.email,
      role: created.role,
      created_at: created.createdAt.toISOString(),
    };
  }

  async updateMemberRole(
    organizationId: string,
    actorRole: OrganizationRole,
    memberId: string,
    input: UpdateMemberRoleInput,
  ): Promise<MemberDto> {
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.organizationMember.findFirst({
        where: { id: memberId, organizationId },
        include: { user: { select: { id: true, name: true, email: true } } },
      });

      if (!target) {
        throw new AppError('NOT_FOUND', 404, 'Member not found');
      }

      if ((target.role === 'OWNER' || input.role === 'OWNER') && actorRole !== 'OWNER') {
        throw new AppError('FORBIDDEN', 403, 'Only an OWNER can modify OWNER roles');
      }

      if (target.role === 'OWNER' && input.role !== 'OWNER') {
        const ownerCount = await tx.organizationMember.count({
          where: { organizationId, role: 'OWNER' },
        });
        if (ownerCount <= 1) {
          throw new AppError('STATE_CONFLICT', 409, 'Cannot demote the last OWNER');
        }
      }

      const updated = await tx.organizationMember.update({
        where: { id: target.id },
        data: { role: input.role },
      });

      return {
        id: updated.id,
        user_id: target.user.id,
        name: target.user.name,
        email: target.user.email,
        role: updated.role,
        created_at: updated.createdAt.toISOString(),
      };
    });
  }

  async removeMember(
    organizationId: string,
    actorRole: OrganizationRole,
    memberId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const target = await tx.organizationMember.findFirst({
        where: { id: memberId, organizationId },
        select: { id: true, role: true },
      });

      if (!target) {
        throw new AppError('NOT_FOUND', 404, 'Member not found');
      }

      if (target.role === 'OWNER' && actorRole !== 'OWNER') {
        throw new AppError('FORBIDDEN', 403, 'Only an OWNER can remove an OWNER');
      }

      if (target.role === 'OWNER') {
        const ownerCount = await tx.organizationMember.count({
          where: { organizationId, role: 'OWNER' },
        });
        if (ownerCount <= 1) {
          throw new AppError('STATE_CONFLICT', 409, 'Cannot remove the last OWNER');
        }
      }

      await tx.organizationMember.delete({ where: { id: target.id } });
    });
  }
}

import { randomBytes } from 'node:crypto';
import type { Env } from '@hookrelay/config';
import type { LoginInput, RegisterInput } from '@hookrelay/contracts';
import type { OrganizationRole, PrismaClient } from '@hookrelay/database';
import { AppError } from '../../errors/app-error.js';
import { hashSessionToken } from '../../middleware/authenticate-session.js';
import { hashPassword, verifyDummyPassword, verifyPassword } from './password.js';

export interface AuthSessionResult {
  user: {
    id: string;
    name: string;
    email: string;
  };
  organization?: {
    id: string;
    name: string;
    slug: string;
    role: OrganizationRole;
  };
  rawToken: string;
  expiresAt: Date;
}

export interface MeDto {
  user: {
    id: string;
    name: string;
    email: string;
    created_at: string;
  };
  memberships: {
    organization_id: string;
    name: string;
    slug: string;
    role: OrganizationRole;
  }[];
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

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly env: Env,
  ) {}

  private newSessionData() {
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(Date.now() + this.env.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
    return { rawToken, tokenHash, expiresAt };
  }

  async register(input: RegisterInput, userAgent?: string): Promise<AuthSessionResult> {
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing) {
      throw new AppError('STATE_CONFLICT', 409, 'Email is already registered');
    }

    const passwordHash = await hashPassword(input.password);
    const { rawToken, tokenHash, expiresAt } = this.newSessionData();
    const slug = makeOrgSlug(input.organization_name);

    const result = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name: input.name,
          email: input.email,
          passwordHash,
        },
        select: { id: true, name: true, email: true },
      });

      const org = await tx.organization.create({
        data: {
          name: input.organization_name,
          slug,
        },
        select: { id: true, name: true, slug: true },
      });

      await tx.organizationMember.create({
        data: {
          organizationId: org.id,
          userId: user.id,
          role: 'OWNER',
        },
      });

      await tx.session.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
          userAgent: userAgent?.slice(0, 255),
        },
      });

      return { user, org };
    });

    return {
      user: result.user,
      organization: { ...result.org, role: 'OWNER' },
      rawToken,
      expiresAt,
    };
  }

  async login(input: LoginInput, userAgent?: string): Promise<AuthSessionResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, name: true, email: true, passwordHash: true },
    });

    if (!user) {
      await verifyDummyPassword(input.password);
      throw new AppError('UNAUTHENTICATED', 401, 'Invalid email or password');
    }

    const valid = await verifyPassword(user.passwordHash, input.password);
    if (!valid) {
      throw new AppError('UNAUTHENTICATED', 401, 'Invalid email or password');
    }

    const { rawToken, tokenHash, expiresAt } = this.newSessionData();
    await this.prisma.session.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt,
        userAgent: userAgent?.slice(0, 255),
      },
    });

    return {
      user: { id: user.id, name: user.name, email: user.email },
      rawToken,
      expiresAt,
    };
  }

  async logout(rawToken: string | null): Promise<void> {
    if (!rawToken) {
      return;
    }
    const tokenHash = hashSessionToken(rawToken);
    await this.prisma.session.deleteMany({ where: { tokenHash } });
  }

  async me(userId: string): Promise<MeDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        createdAt: true,
        memberships: {
          select: {
            role: true,
            organization: {
              select: { id: true, name: true, slug: true },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!user) {
      throw new AppError('UNAUTHENTICATED', 401, 'Session is invalid');
    }

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        created_at: user.createdAt.toISOString(),
      },
      memberships: user.memberships.map((m) => ({
        organization_id: m.organization.id,
        name: m.organization.name,
        slug: m.organization.slug,
        role: m.role,
      })),
    };
  }
}

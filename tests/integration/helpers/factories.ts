import { randomBytes } from 'node:crypto';
import type { OrganizationRole } from '@hookrelay/database';
import { hashSessionToken } from '../../../apps/api/src/middleware/authenticate-session.js';
import { testPrisma } from './db.js';

export interface TestActor {
  userId: string;
  organizationId: string;
  role: OrganizationRole;
  cookie: string;
  headers: Record<string, string>;
}

/**
 * Creates a user, organization, membership, and active session in the test DB.
 */
export async function createOrgWithUser(options?: {
  role?: OrganizationRole;
  email?: string;
  orgSlug?: string;
  dashboardOrigin?: string;
}): Promise<TestActor> {
  const suffix = randomBytes(4).toString('hex');
  const role = options?.role ?? 'OWNER';
  const email = options?.email ?? `user-${suffix}@example.com`;
  const slug = options?.orgSlug ?? `org-${suffix}`;
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);

  const user = await testPrisma.user.create({
    data: {
      name: `User ${suffix}`,
      email,
      passwordHash: 'not-used-in-session-factory',
    },
  });

  const org = await testPrisma.organization.create({
    data: {
      name: `Org ${suffix}`,
      slug,
    },
  });

  await testPrisma.organizationMember.create({
    data: {
      organizationId: org.id,
      userId: user.id,
      role,
    },
  });

  await testPrisma.session.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });

  const cookie = `hr_session=${rawToken}`;
  return {
    userId: user.id,
    organizationId: org.id,
    role,
    cookie,
    headers: {
      Cookie: cookie,
      'X-Organization-Id': org.id,
      Origin: options?.dashboardOrigin ?? 'http://localhost:3000',
      'X-Requested-With': 'hookrelay-dashboard',
    },
  };
}

/**
 * Adds a new user with a specific role to an existing organization.
 */
export async function addMemberToOrg(
  organizationId: string,
  role: OrganizationRole,
): Promise<TestActor> {
  const suffix = randomBytes(4).toString('hex');
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);

  const user = await testPrisma.user.create({
    data: {
      name: `Member ${suffix}`,
      email: `member-${suffix}@example.com`,
      passwordHash: 'not-used-in-session-factory',
    },
  });

  await testPrisma.organizationMember.create({
    data: {
      organizationId,
      userId: user.id,
      role,
    },
  });

  await testPrisma.session.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });

  const cookie = `hr_session=${rawToken}`;
  return {
    userId: user.id,
    organizationId,
    role,
    cookie,
    headers: {
      Cookie: cookie,
      'X-Organization-Id': organizationId,
      Origin: 'http://localhost:3000',
      'X-Requested-With': 'hookrelay-dashboard',
    },
  };
}

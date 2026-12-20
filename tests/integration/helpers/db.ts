import { createPrismaClient } from '@hookrelay/database';

const testDbUrl =
  process.env.DATABASE_URL_TEST ??
  'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test';

export const testPrisma = createPrismaClient(testDbUrl);

const TABLES = [
  'audit_logs',
  'outbox_messages',
  'idempotency_keys',
  'delivery_attempts',
  'deliveries',
  'events',
  'endpoint_subscriptions',
  'endpoints',
  'api_keys',
  'organization_members',
  'organizations',
  'sessions',
  'users',
];

/**
 * Truncates all tables in the test database so each test starts clean.
 */
export async function resetDb(): Promise<void> {
  await testPrisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${TABLES.join(', ')} RESTART IDENTITY CASCADE;`,
  );
}

import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * Runs Prisma migrations once against the test database before integration tests.
 */
export default function globalSetup(): void {
  const testDbUrl =
    process.env.DATABASE_URL_TEST ??
    'postgresql://hookrelay:hookrelay@localhost:5433/hookrelay_test';

  execSync('pnpm --filter @hookrelay/database exec prisma migrate deploy', {
    cwd: resolve(import.meta.dirname, '../../..'),
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: testDbUrl,
    },
  });
}

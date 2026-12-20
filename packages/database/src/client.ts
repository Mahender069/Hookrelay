import { PrismaClient } from '@prisma/client';

/**
 * Creates a PrismaClient configured with the given database URL.
 */
export function createPrismaClient(databaseUrl?: string): PrismaClient {
  return new PrismaClient(
    databaseUrl
      ? {
          datasources: {
            db: { url: databaseUrl },
          },
        }
      : undefined,
  );
}

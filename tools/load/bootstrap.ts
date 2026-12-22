import { createPrismaClient } from '@hookrelay/database';
import { generateApiKey } from '@hookrelay/core';

const databaseUrl = process.env.DATABASE_URL;
const pepper = process.env.API_KEY_PEPPER;
if (!databaseUrl || !pepper) throw new Error('DATABASE_URL and API_KEY_PEPPER are required');

const prisma = createPrismaClient(databaseUrl);
const suffix = Date.now().toString(36);
try {
  const organization = await prisma.organization.create({
    data: { name: 'HookRelay load test', slug: `load-${suffix}` },
  });
  const generated = generateApiKey(pepper);
  const apiKey = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      name: 'load test',
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
    },
  });
  process.stdout.write(`${JSON.stringify({ organizationId: organization.id, apiKey: generated.fullKey })}\n`);
  process.stderr.write(`${JSON.stringify({ organizationId: organization.id, apiKeyId: apiKey.id })}\n`);
} finally {
  await prisma.$disconnect();
}

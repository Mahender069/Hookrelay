import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  splitting: false,
  external: ['@prisma/client', 'pino', 'prom-client'],
  noExternal: [/^@hookrelay\//],
});

import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/publisher.ts', 'src/consumer.ts', 'src/scheduler.ts'],
  format: ['esm'],
  outDir: 'dist',
  external: ['@prisma/client', 'pino', 'prom-client'],
  noExternal: [/^@hookrelay\//],
});

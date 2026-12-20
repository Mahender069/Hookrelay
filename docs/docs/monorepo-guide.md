# Monorepo & Day-1 Setup Guide

New to monorepos? Read §1–§2, then follow §3 to create the skeleton. After this, Phase 0 is mostly done.

---

## 1. What a monorepo is (and why here)

**One git repository, several packages that depend on each other.** HookRelay has three apps (`api`, `worker`, `dashboard`) that must agree on the same event schema, retry rules, signing logic and DB models. In separate repos you'd publish and version shared code; in a monorepo you import it directly and change both sides in one commit.

**pnpm workspaces** make it work:

- `pnpm-workspace.yaml` lists the folders that contain packages.
- Each package has its own `package.json` with a **scoped name** (`@hookrelay/core`).
- To depend on a sibling you write `"@hookrelay/core": "workspace:*"`. pnpm symlinks it into `node_modules`, so `import { signPayload } from '@hookrelay/core'` just works.
- One lockfile at the root; `pnpm install` once installs everything.
- `pnpm --filter @hookrelay/api dev` runs a script in one package; `pnpm -r typecheck` runs it in all.

### "Internal packages" pattern we use
Shared packages export their **TypeScript source** directly (`"exports": { ".": "./src/index.ts" }`). Apps run with `tsx` (dev) and are bundled with `tsup` (build), which compiles the shared code in. No separate build step per package, no stale compiled output while you iterate.

> If you hit module-resolution trouble, fix the package's `exports`/`tsconfig` — don't add path aliases or copy files.

### Rules of thumb
- A package is a **boundary**. If `api` needs something from `worker`, it belongs in a package both import.
- `packages/core` = pure logic, no I/O. Everything else may do I/O.
- Never import via relative paths across packages (`../../packages/core/src/x`). Always the package name.

---

## 2. Target layout

See `AGENT.md §6` for the full tree. Package names:

| Folder | Name |
|---|---|
| `apps/api` | `@hookrelay/api` |
| `apps/worker` | `@hookrelay/worker` |
| `apps/dashboard` | `@hookrelay/dashboard` |
| `packages/core` | `@hookrelay/core` |
| `packages/database` | `@hookrelay/database` |
| `packages/contracts` | `@hookrelay/contracts` |
| `packages/config` | `@hookrelay/config` |
| `packages/observability` | `@hookrelay/observability` |
| `tools/receiver-sim` | `@hookrelay/receiver-sim` |
| `tools/demo` | `@hookrelay/demo` |

---

## 3. Create the skeleton (Phase 0, step by step)

```bash
mkdir hookrelay && cd hookrelay
git init
corepack enable                 # gives you pnpm matching "packageManager"
pnpm init                       # then edit package.json as below

mkdir -p apps/{api,worker,dashboard} packages/{core,database,contracts,config,observability} \
         tools/{receiver-sim,demo} tests/{integration,e2e,load} infra/{docker,prometheus,grafana} docs
```

Copy these docs into `docs/` and `AGENT.md` + `PROGRESS.md` into the root. Save your original spec as `docs/SPEC.md`.

### `pnpm-workspace.yaml`
```yaml
packages:
  - "apps/*"
  - "packages/*"
  - "tools/*"
```

### Root `package.json`
```json
{
  "name": "hookrelay",
  "private": true,
  "packageManager": "pnpm@<pin the version you installed>",
  "engines": { "node": ">=22" },
  "scripts": {
    "dev:infra": "docker compose up -d postgres rabbitmq redis",
    "dev:api": "pnpm --filter @hookrelay/api dev",
    "dev:consumer": "pnpm --filter @hookrelay/worker dev:consumer",
    "dev:publisher": "pnpm --filter @hookrelay/worker dev:publisher",
    "dev:scheduler": "pnpm --filter @hookrelay/worker dev:scheduler",
    "dev:dashboard": "pnpm --filter @hookrelay/dashboard dev",
    "db:migrate": "pnpm --filter @hookrelay/database migrate:dev",
    "db:reset": "pnpm --filter @hookrelay/database migrate:reset",
    "typecheck": "pnpm -r typecheck",
    "lint": "eslint .",
    "format": "prettier --write .",
    "test": "vitest run --project unit",
    "test:integration": "vitest run --project integration"
  }
}
```

### A shared package (`packages/core/package.json`)
```json
{
  "name": "@hookrelay/core",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit" }
}
```

### An app depending on it (`apps/api/package.json`, excerpt)
```json
{
  "name": "@hookrelay/api",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsup src/server.ts --format esm",
    "start": "node dist/server.js",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@hookrelay/core": "workspace:*",
    "@hookrelay/contracts": "workspace:*",
    "@hookrelay/database": "workspace:*",
    "@hookrelay/config": "workspace:*",
    "@hookrelay/observability": "workspace:*"
  }
}
```
Then `pnpm install` from the root. (When bundling with `tsup`, make workspace packages bundled-in and keep `@prisma/client` external — check tsup's `noExternal` / `external` options.)

### `tsconfig.base.json` (root)
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "forceConsistentCasingInFileNames": true,
    "noEmit": true,
    "types": ["node"]
  }
}
```
Each package: `{ "extends": "../../tsconfig.base.json", "include": ["src"] }` (the dashboard adds DOM libs and JSX settings).

### `vitest.config.ts` (root, two projects)
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'] } },
      { test: { name: 'integration', include: ['tests/integration/**/*.test.ts', 'tests/e2e/**/*.test.ts'],
                globalSetup: ['tests/integration/helpers/global-setup.ts'],
                fileParallelism: false, testTimeout: 30_000 } },
    ],
  },
});
```
> Vitest's multi-project config syntax has changed between versions (`workspace` vs `projects`). Check the installed version's docs.

### `docker-compose.yml`
```yaml
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: hookrelay
      POSTGRES_PASSWORD: hookrelay
      POSTGRES_DB: hookrelay
    ports: ["5432:5432"]
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./infra/docker/init-test-db.sql:/docker-entrypoint-initdb.d/init-test-db.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U hookrelay"]
      interval: 5s
      timeout: 3s
      retries: 10

  rabbitmq:
    image: rabbitmq:4-management
    environment:
      RABBITMQ_DEFAULT_USER: hookrelay
      RABBITMQ_DEFAULT_PASS: hookrelay
    ports: ["5672:5672", "15672:15672"]     # 15672 = management UI
    healthcheck:
      test: ["CMD", "rabbitmq-diagnostics", "-q", "ping"]
      interval: 10s
      timeout: 5s
      retries: 10

  redis:
    image: redis:7-alpine
    ports: ["6379:6379"]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  pgdata:
```

`infra/docker/init-test-db.sql`:
```sql
CREATE DATABASE hookrelay_test;
```
(Runs only the first time the volume is created. If you already have a volume, create the DB manually or `docker compose down -v`.)

### `.env.example`
```dotenv
NODE_ENV=development
LOG_LEVEL=debug

# --- API ---
API_PORT=4000
DASHBOARD_ORIGIN=http://localhost:3000
SESSION_COOKIE_NAME=hr_session
SESSION_TTL_DAYS=7

# --- Infra ---
DATABASE_URL=postgresql://hookrelay:hookrelay@localhost:5432/hookrelay
DATABASE_URL_TEST=postgresql://hookrelay:hookrelay@localhost:5432/hookrelay_test
REDIS_URL=redis://localhost:6379
RABBITMQ_URL=amqp://hookrelay:hookrelay@localhost:5672

# --- Secrets (dev values only; generate real ones for production) ---
API_KEY_PEPPER=replace-with-long-random-string
ENDPOINT_SECRET_ENCRYPTION_KEY=replace-with-base64-of-32-random-bytes
ENDPOINT_SECRET_KEY_VERSION=v1

# --- Limits ---
MAX_EVENT_BYTES=262144
INGEST_RATE_LIMIT_PER_SEC=100
IDEMPOTENCY_TTL_HOURS=24
RESPONSE_EXCERPT_MAX_BYTES=2048

# --- Delivery & retry (dev profile: fast, for demos) ---
DEFAULT_ENDPOINT_TIMEOUT_MS=5000
MAX_ENDPOINT_TIMEOUT_MS=30000
DEFAULT_MAX_ATTEMPTS=8
RETRY_BASE_DELAY_MS=5000
RETRY_MAX_DELAY_MS=3600000
# Production-ish profile example: RETRY_BASE_DELAY_MS=30000, DEFAULT_MAX_ATTEMPTS=10
DELIVERY_LEASE_SLACK_MS=30000

# --- Worker loops ---
WORKER_PREFETCH=10
OUTBOX_BATCH_SIZE=50
OUTBOX_POLL_INTERVAL_MS=500
OUTBOX_CLAIM_TTL_MS=30000
SCHEDULER_POLL_INTERVAL_MS=1000
SCHEDULER_BATCH_SIZE=100
PENDING_SWEEP_AFTER_SECS=300

# --- SSRF ---
# DEV/TEST ONLY. The process must refuse to start if this is true and NODE_ENV=production.
SSRF_ALLOW_PRIVATE=false
```

Add `.env`, `node_modules`, `dist`, `coverage` to `.gitignore`.

### Env parsing
`packages/config/src/env.ts` parses `process.env` with Zod **once**, fails fast with a readable message listing every invalid var, and exports a typed `Env`. Each app calls `loadEnv()` at startup and passes values down. Nothing else reads `process.env`.

---

## 4. Phase 0 smoke check

```bash
pnpm install
pnpm dev:infra                         # three containers healthy
pnpm db:migrate                        # schema applied
pnpm dev:api                           # curl localhost:4000/health → { db: "ok", redis: "ok", rabbitmq: "ok" }
pnpm typecheck && pnpm lint && pnpm test
```

RabbitMQ UI: http://localhost:15672 (hookrelay / hookrelay).

---

## 5. Common pitfalls

| Symptom | Likely cause |
|---|---|
| `Cannot find module '@hookrelay/core'` | Forgot `workspace:*` dep or didn't re-run `pnpm install` |
| Types resolve but runtime import fails | Package `exports` points at a file that doesn't exist, or the app isn't run through `tsx`/`tsup` |
| Prisma client not found in another package | Generate the client and import it only through `@hookrelay/database` |
| Integration tests interfere with each other | Running files in parallel against one DB — keep `fileParallelism: false` |
| Works on your machine, fails in CI | Missing service containers or env vars in the workflow |

# AGENT.md — HookRelay

> Rulebook for AI coding agents (Claude Code, Codex, Cursor, Copilot, etc.) **and** for the human building this.
> If your tool expects a different filename, copy this file to `CLAUDE.md` or `AGENTS.md`. Keep one source of truth.

---

## 1. What this project is

HookRelay is a **multi-tenant webhook delivery platform**. Customers submit events via API key; HookRelay durably stores them, fans them out to subscribed HTTP endpoints, retries failures with backoff, records every attempt, supports replay, and exposes a dashboard.

Guarantee: **at-least-once delivery attempts** with stable IDs. Never claim or build "exactly-once".

Product intent lives in `docs/SPEC.md`. Where `docs/SPEC.md` and `docs/decisions.md` disagree, **`docs/decisions.md` wins**.

---

## 2. Read order (every session, before writing code)

1. `AGENT.md` (this file)
2. `PROGRESS.md` — what phase we're in, what's done, what's next
3. `docs/architecture.md` — how the pieces fit
4. The docs for the current phase — `docs/phases.md` says which ones
5. `docs/decisions.md` — where we deliberately deviate from the spec

Do not read or "improve" code outside the current phase unless asked.

---

## 3. Working agreement

- **One phase at a time. One vertical slice at a time.** Never generate the whole system in one go.
- **Plan first.** Before coding a task, write a short plan (files to touch, tests to add, assumptions). Wait for a go-ahead if the plan is bigger than ~5 files or touches the schema.
- **Small steps.** One task = one commit. Each commit leaves `pnpm typecheck`, `pnpm lint` and `pnpm test` green.
- **Tests ship with the feature**, not after. See `docs/testing.md`.
- **Don't trust memory for library APIs.** Check the current official docs for the installed version (Prisma, amqplib, undici, Zod, Express, Vitest). Don't paste old-version snippets.
- **Update docs in the same commit** as any behavior change. Stale docs are bugs.
- **Explain as you go.** The human is learning (monorepos, testing, distributed-systems patterns). When you introduce a non-obvious pattern (outbox, lease, `SKIP LOCKED`, jitter), add a 2–4 line comment saying *why*, not *what*.
- **Ask, don't guess**, when something is ambiguous. List your assumptions at the end of every task.

### Ask the human first before
- adding a new dependency
- changing the database schema in a way not described in `docs/database.md`
- changing an API contract in `docs/api.md`
- weakening any rule in §5 or `docs/security.md`
- skipping or deleting a test

---

## 4. Stack (pinned in `package.json`; check versions before use)

| Concern | Choice |
|---|---|
| Runtime / language | Node.js (current LTS), TypeScript `strict` |
| Package manager | **pnpm** workspaces (never npm/yarn) |
| API | Express 5 |
| Validation | Zod (shared schemas in `@hookrelay/contracts`) |
| DB / ORM | PostgreSQL + Prisma (raw SQL via `$queryRaw` for locking queries) |
| Queue | RabbitMQ via `amqplib` (confirm channels, manual acks) |
| Cache / rate limit | Redis (never the source of truth for delivery state) |
| Outbound HTTP | `undici` with a custom, SSRF-safe connect/lookup |
| Logging / metrics | Pino / prom-client |
| Passwords | Argon2id |
| Tests | Vitest, Supertest |
| Dashboard | React + Vite + React Router + TanStack Query |
| Local infra | Docker Compose |
| Dev runner / builder | `tsx` (dev) / `tsup` (build) |

---

## 5. Non-negotiable invariants

Breaking any of these is a bug, even if tests pass.

1. **PostgreSQL is the source of truth.** RabbitMQ only transports work. Redis never holds the only copy of anything important.
2. **Transactional outbox.** Event + deliveries + outbox rows commit in **one** transaction. Never publish to RabbitMQ from the API request path.
3. **Ack after durable state.** A worker acks a queue message only after the attempt result is committed in Postgres.
4. **Guarded state transitions.** Every delivery status change is a single `UPDATE ... WHERE status = <expected> [AND locked_by = ...]`. Zero rows updated means "someone else owns it" — stop, don't force.
5. **Every non-terminal delivery has a recovery path independent of the broker** (publisher, scheduler, lease reaper, stuck-PENDING sweeper). See `docs/delivery-engine.md`.
6. **Tenant scoping on every query.** Customer-owned data is always queried with `organizationId` from the authenticated context — never from the request body, never by `id` alone.
7. **Never persist or log** raw API keys, signing secrets, cookies, `Authorization` headers, or unbounded response bodies.
8. **Sign the exact bytes you send.** Serialize once, sign that string, send that string.
9. **SSRF-safe egress.** Validate URL at registration **and** at connect time; reject private/reserved IPs; redirects disabled. Never use a plain `fetch`/`axios` for customer URLs.
10. **Bounded everything.** Body size, response excerpt size, timeouts, retries, prefetch, batch sizes, pagination limits.
11. **Attempts are append-only.** Never update or delete `delivery_attempts` rows (except retention cleanup).
12. **Consumers must be idempotent.** Assume duplicate queue messages and duplicate HTTP requests.
13. **No `any`, no `console.log`, no swallowed errors.**

---

## 6. Repository layout

```
hookrelay/
├── AGENT.md  PROGRESS.md  README.md
├── apps/
│   ├── api/          # Express API (HTTP only)
│   ├── worker/       # entrypoints: consumer, publisher, scheduler
│   └── dashboard/    # React + Vite
├── packages/
│   ├── core/         # PURE domain logic: ids, retry policy, state rules, signing, url/ip safety. No I/O.
│   ├── database/     # Prisma schema, client, raw-SQL helpers
│   ├── contracts/    # Zod schemas + inferred types shared by api/dashboard/worker
│   ├── config/       # env parsing, shared tsconfig/eslint presets
│   └── observability/# pino logger, prom-client registry
├── tools/
│   ├── receiver-sim/ # configurable fake webhook receiver
│   └── demo/         # seed + demo scripts
├── tests/            # integration/, e2e/, load/ (unit tests live next to source)
├── infra/            # docker, prometheus, grafana
└── docs/
```

### Dependency rules
- `apps/*` may import `packages/*`. **Apps never import other apps.**
- `packages/core` imports nothing from the repo and does no I/O (no Prisma, Express, fs, network). Time and randomness are **injected** so it's trivially testable.
- `packages/contracts` depends only on Zod.
- `packages/database` may depend on `core` types; `core` never depends on `database`.
- Controllers → services → Prisma. Services never touch `req`/`res`.

---

## 7. Commands

```bash
pnpm install
pnpm dev:infra                 # docker compose up -d postgres rabbitmq redis
pnpm db:migrate                # prisma migrate dev
pnpm db:reset                  # dev only
pnpm dev:api                   # API on :4000
pnpm dev:consumer              # delivery consumer
pnpm dev:publisher             # outbox publisher
pnpm dev:scheduler             # retry scheduler + reaper + sweeper
pnpm dev:dashboard             # Vite on :3000
pnpm typecheck && pnpm lint && pnpm test
pnpm test:integration          # needs infra running
pnpm --filter @hookrelay/api <script>    # run one package's script
```

---

## 8. Code conventions

- TypeScript `strict` + `noUncheckedIndexedAccess`. Prefer `unknown` + narrowing over `any`.
- Files: `kebab-case.ts`. Module files: `x.routes.ts`, `x.controller.ts`, `x.service.ts`, `x.schema.ts`.
- JSON over the wire is **snake_case**; TypeScript/Prisma is **camelCase**. Map at the controller/DTO boundary only.
- Public IDs: `evt_<ulid>`, `dlv_<ulid>`. Internal PKs are UUIDs and never leave the backend (except non-public resources like endpoints/API keys, which expose UUIDs).
- Errors: throw `AppError(code, httpStatus, message)` from services; one error-handler middleware maps to the standard error shape. Error codes are in `docs/api.md`.
- Validate **every** external input (HTTP body/query/params, queue messages, env) with Zod at the boundary.
- Logging: `logger.info({ deliveryId, attempt }, 'attempt finished')`. Structured fields, no string concatenation, redact secrets.
- Config: read env **only** in `packages/config`; pass typed config down.
- Background loops use `setTimeout` chains (not `setInterval`) so ticks never overlap; all loops stop on `SIGTERM`.
- Comments explain *why*. Don't narrate obvious code.

---

## 9. Git

- Branch per phase: `phase-3-ingestion`. Commit per task: conventional commits (`feat(api): ...`, `test(worker): ...`, `docs: ...`).
- Never commit `.env`, keys, or real secrets. `.env.example` only.
- Don't rewrite history on shared branches.

---

## 10. Definition of done (per task)

- [ ] Behavior matches the relevant doc (or the doc is updated in the same commit)
- [ ] Unit tests for pure logic; integration tests for anything touching DB/queue
- [ ] Failure path tested at least once (not just the happy path)
- [ ] `pnpm typecheck && pnpm lint && pnpm test` green
- [ ] No invariant in §5 violated; tenant scoping checked
- [ ] `PROGRESS.md` updated
- [ ] Final message lists: what changed, how to run/verify it, assumptions, anything deferred

---

## 11. Things you must not do

- Don't build ahead of the current phase "to save time".
- Don't introduce microservices, Kafka, or a workflow engine. Modular monolith + separate worker processes.
- Don't store secrets/keys in code, tests, fixtures, or logs.
- Don't "fix" a failing test by weakening the assertion without saying so.
- Don't add `SSRF_ALLOW_PRIVATE=true` to anything except local dev/test config.
- Don't disable TypeScript or ESLint rules with blanket ignores.

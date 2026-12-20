# PROGRESS

> The agent reads this at the start of every session and updates it at the end of every task.
> Keep it short and current. History lives in git.

**Current phase:** Phase 1 — Identity & tenants (complete; ready for Phase 3)
**Current branch:** `phase-1-identity`
**Last updated:** 2026-12-20 by agent

---

## Phase checklist

- [x] **Phase 0** — Repository & foundations
- [x] **Phase 1** — Identity & tenants
- [x] **Phase 2** — Endpoint management & SSRF protection
- [ ] **Phase 3** — Event ingestion (transactional outbox)
- [ ] **Phase 4** — Queue & first delivery
- [ ] **Phase 5** — Reliability (retries, recovery, replay)
- [ ] **Phase 6** — Dashboard
- [ ] **Phase 7** — Production-minded hardening

## In progress
_(none)_

## Done recently
- Implemented Phase 1: `packages/core` (`ids.ts`, `api-keys.ts`), `packages/contracts` (`auth.schema.ts`, `organizations.schema.ts`, `api-keys.schema.ts`), `apps/api` auth (Argon2id, sessions, fail-closed Redis rate limiter), organizations/members (last-OWNER guard), API keys + `authenticate-api-key` middleware, and integration tests (`auth`, `organizations`, `api-keys`, `tenant-isolation`)
- Implemented Phase 2: `packages/core` (`ip-safety.ts`, `url-safety.ts`, `secrets.ts`), `packages/contracts` (`endpoints.schema.ts`), `apps/api` session/membership middleware + `/api/v1/endpoints` CRUD, subscriptions, soft-disable, secret rotation + audit log, and unit + integration tests (`69` unit, `6` integration)
- Completed Phase 0 verification (`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:integration` all green against Docker Postgres/Redis/RabbitMQ)
- Implemented Phase 0 repository & foundations: root configs, Docker Compose, `packages/config`, `packages/observability`, `packages/core` & `packages/contracts` skeletons, `packages/database` Prisma schema + initial migration + raw-SQL constraints/indexes, `apps/api` (`createApp()`, `/health`, `AppError`, error-handler, `validate`), `tests/integration/helpers` + `health.test.ts`, and `.github/workflows/ci.yml`

## Decisions made this session
_(also add to docs/decisions.md if it changes the design)_

## Assumptions the human should confirm
_(agent lists them; human ticks or corrects)_

## Known issues / deferred
_(things intentionally postponed, with the phase they belong to)_

## Next session start here
_(the exact next task and the docs to read)_

---

## Definition of Done (SPEC §21)

- [ ] User can register and create an organization
- [ ] Organization members have roles
- [ ] API keys generated, hashed, displayed once, revocable
- [ ] Endpoints and event subscriptions manageable
- [ ] Endpoint signing secrets encrypted at rest
- [ ] Ingestion authenticated, validated, rate-limited, idempotent
- [ ] Event, delivery and outbox records committed atomically
- [ ] Outbox messages reliably published to RabbitMQ
- [ ] Workers claim and process deliveries safely
- [ ] Every HTTP attempt durably recorded
- [ ] Retry scheduling: backoff, jitter, limits, `Retry-After`
- [ ] Failed deliveries replayable without deleting history
- [ ] Outgoing webhooks signed
- [ ] SSRF protections tested
- [ ] Tenant isolation covered by integration tests
- [ ] Dashboard exposes events, endpoints, deliveries, attempts, analytics
- [ ] Logs and metrics make failures diagnosable
- [ ] Docker Compose starts the complete local stack
- [ ] README explains setup, architecture, API usage, and failure demo

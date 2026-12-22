# PROGRESS

> The agent reads this at the start of every session and updates it at the end of every task.
> Keep it short and current. History lives in git.

**Current phase:** Phase 6 — Dashboard (complete; ready for Phase 7)
**Current branch:** `phase-6-dashboard`
**Last updated:** 2026-12-22

---

## Phase checklist

- [x] **Phase 0** — Repository & foundations
- [x] **Phase 1** — Identity & tenants
- [x] **Phase 2** — Endpoint management & SSRF protection
- [x] **Phase 3** — Event ingestion (transactional outbox)
- [x] **Phase 4** — Queue & first delivery
- [x] **Phase 5** — Reliability (retries, recovery, replay)
- [x] **Phase 6** — Dashboard
- [ ] **Phase 7** — Production-minded hardening

## In progress

_(none)_

## Done recently
- Implemented Phase 5 reliability: pure retry classification/backoff/Retry-After policy and delivery transitions; injected worker clock/RNG; retry-aware attempt completion; DB-backed due-retry scheduler, lease reaper with synthetic `LEASE_EXPIRED` attempts, and stale-PENDING sweeper; replay/cancel and capped bulk replay with audit logs; receiver simulator routes; and unit plus database-backed failure-injection coverage
- Implemented Phase 6 dashboard: documented and implemented tenant-scoped analytics overview/timeseries APIs, replaced the initialized `apps/web` scaffold with a Vite/React dashboard, added cookie-authenticated organization switching, endpoint/event/delivery/API-key screens, local timestamp display, bounded JSON viewing, confirmation dialogs, one-time secret reveals, dashboard unit tests, and analytics integration coverage
- Implemented Phase 4 delivery: RabbitMQ quorum/DLX topology, confirm-based outbox publisher with stale-claim recovery, validated delivery messages, guarded consumer claims and completions, signed SSRF-safe HTTP with bounded response excerpts, append-only attempts before ack, receiver simulator, and tenant-scoped delivery/attempt read APIs; verification passed with 82 unit tests, 21 integration tests, lint, typecheck, and build

- Implemented Phase 3 event ingestion: canonical JSON/SHA-256 request hashing, event contracts, API-key authenticated `POST /events`, fail-open Redis token-bucket limiter, transactional event/delivery/outbox writes, idempotency conflict handling, tenant-scoped event list/detail APIs, and integration coverage for concurrency, fan-out, inactive endpoints, payload limits, and tenant isolation
- Implemented Phase 1: `packages/core` (`ids.ts`, `api-keys.ts`), `packages/contracts` (`auth.schema.ts`, `organizations.schema.ts`, `api-keys.schema.ts`), `apps/api` auth (Argon2id, sessions, fail-closed Redis rate limiter), organizations/members (last-OWNER guard), API keys + `authenticate-api-key` middleware, and integration tests (`auth`, `organizations`, `api-keys`, `tenant-isolation`)
- Implemented Phase 2: `packages/core` (`ip-safety.ts`, `url-safety.ts`, `secrets.ts`), `packages/contracts` (`endpoints.schema.ts`), `apps/api` session/membership middleware + `/api/v1/endpoints` CRUD, subscriptions, soft-disable, secret rotation + audit log, and unit + integration tests (`69` unit, `6` integration)
- Completed Phase 0 verification (`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:integration` all green against Docker Postgres/Redis/RabbitMQ)
- Implemented Phase 0 repository & foundations: root configs, Docker Compose, `packages/config`, `packages/observability`, `packages/core` & `packages/contracts` skeletons, `packages/database` Prisma schema + initial migration + raw-SQL constraints/indexes, `apps/api` (`createApp()`, `/health`, `AppError`, error-handler, `validate`), `tests/integration/helpers` + `health.test.ts`, and `.github/workflows/ci.yml`

## Decisions made this session

- Analytics ranges default to the previous 24 hours; timeseries responses are bounded to 1,000 buckets and event counts remain organization-wide when an endpoint filter is supplied.
- The dashboard uses the documented API envelopes and keeps one-time signing secrets/API keys in modal state only; it never stores or refetches revealed values.

## Assumptions the human should confirm

_(agent lists them; human ticks or corrects)_

## Known issues / deferred

_(things intentionally postponed, with the phase they belong to)_

## Next session start here

Implement Phase 7 production-minded hardening; use `docs/docs/phases.md` and the operations/security docs for the phase-specific read list and acceptance criteria.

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
- [x] Dashboard exposes events, endpoints, deliveries, attempts, analytics
- [ ] Logs and metrics make failures diagnosable
- [ ] Docker Compose starts the complete local stack
- [ ] README explains setup, architecture, API usage, and failure demo

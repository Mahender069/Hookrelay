# PROGRESS

> The agent reads this at the start of every session and updates it at the end of every task.
> Keep it short and current. History lives in git.

**Current phase:** Phase 7 - Production-minded hardening (implementation complete; resilience measurements recorded)
**Current branch:** `phase-7-hardening`
**Last updated:** 2026-12-23

---

## Phase checklist

- [x] **Phase 0** - Repository & foundations
- [x] **Phase 1** - Identity & tenants
- [x] **Phase 2** - Endpoint management & SSRF protection
- [x] **Phase 3** - Event ingestion (transactional outbox)
- [x] **Phase 4** - Queue & first delivery
- [x] **Phase 5** - Reliability (retries, recovery, replay)
- [x] **Phase 6** - Dashboard
- [x] **Phase 7** - Production-minded hardening

## In progress

_(none)_

## Done recently

- Implemented Phase 7 hardening: Prometheus metrics and Grafana provisioning, operational alerts/runbooks, bounded retention cleanup and scheduler gauges, SSRF and all-route tenant-isolation integration suites, production Dockerfiles/compose profile, graceful shutdown, backup/restore drill, dashboard query-plan pass, README, k6 scripts, and real local ingestion/burst/slow-destination/restart/backup measurements in `docs/capacity.md`
- Implemented Phase 6 dashboard: documented and implemented tenant-scoped analytics overview/timeseries APIs, replaced the initialized `apps/web` scaffold with a Vite/React dashboard, added cookie-authenticated organization switching, endpoint/event/delivery/API-key screens, local timestamp display, bounded JSON viewing, confirmation dialogs, one-time secret reveals, dashboard unit tests, and analytics integration coverage
- Implemented Phase 5 reliability: pure retry classification/backoff/Retry-After policy and delivery transitions; injected worker clock/RNG; retry-aware attempt completion; DB-backed due-retry scheduler, lease reaper with synthetic `LEASE_EXPIRED` attempts, and stale-PENDING sweeper; replay/cancel and capped bulk replay with audit logs; receiver simulator routes; and unit plus database-backed failure-injection coverage
- Implemented Phase 4 delivery: RabbitMQ quorum/DLX topology, confirm-based outbox publisher with stale-claim recovery, validated delivery messages, guarded consumer claims and completions, signed SSRF-safe HTTP with bounded response excerpts, append-only attempts before ack, receiver simulator, and tenant-scoped delivery/attempt read APIs
- Implemented Phase 3 event ingestion: canonical JSON/SHA-256 request hashing, event contracts, API-key authenticated `POST /events`, fail-open Redis token-bucket limiter, transactional event/delivery/outbox writes, idempotency conflict handling, tenant-scoped event list/detail APIs, and integration coverage for concurrency, fan-out, inactive endpoints, payload limits, and tenant isolation
- Implemented Phase 1 identity, organizations, members, API keys, and authentication with integration coverage
- Implemented Phase 2 endpoint CRUD, subscriptions, soft-disable, secret rotation, audit logging, and SSRF validation with unit and integration coverage
- Completed Phase 0 repository foundations, Prisma schema/migrations, API skeleton, observability, config, and CI

## Decisions made this session

- Analytics ranges default to the previous 24 hours; timeseries responses are bounded to 1,000 buckets and event counts remain organization-wide when an endpoint filter is supplied.
- The dashboard uses the documented API envelopes and keeps one-time signing secrets/API keys in modal state only; it never stores or refetches revealed values.
- Optional composite tenant foreign keys were deferred because they require an approved schema migration; current services retain explicit organization predicates and the Phase 7 isolation suite verifies all resource routes.

## Assumptions the human should confirm

_(none)_

## Known issues / deferred

The slow-destination and RabbitMQ/PostgreSQL restart scenarios were run against
the full local stack and their measured results are in `docs/capacity.md`.
Slow destinations drained successfully. The RabbitMQ restart exposed a consumer
re-subscription failure, and the PostgreSQL restart exposed scheduler failure
after a database connection error; both required manual process restarts and
are recorded as operational follow-up items rather than hidden or estimated
away.

## Next session start here

Review and merge `phase-7-hardening`; then address automatic RabbitMQ consumer
re-subscription and scheduler recovery after transient PostgreSQL errors.

---

## Definition of Done (SPEC §21)

- [x] User can register and create an organization
- [x] Organization members have roles
- [x] API keys generated, hashed, displayed once, revocable
- [x] Endpoints and event subscriptions manageable
- [x] Endpoint signing secrets encrypted at rest
- [x] Ingestion authenticated, validated, rate-limited, idempotent
- [x] Event, delivery and outbox records committed atomically
- [x] Outbox messages reliably published to RabbitMQ
- [x] Workers claim and process deliveries safely
- [x] Every HTTP attempt durably recorded
- [x] Retry scheduling: backoff, jitter, limits, `Retry-After`
- [x] Failed deliveries replayable without deleting history
- [x] Outgoing webhooks signed
- [x] SSRF protections tested
- [x] Tenant isolation covered by integration tests
- [x] Dashboard exposes events, endpoints, deliveries, attempts, analytics
- [x] Logs and metrics make failures diagnosable
- [x] Docker Compose production-shaped full profile builds and validates
- [x] README explains setup, architecture, API usage, and failure demo

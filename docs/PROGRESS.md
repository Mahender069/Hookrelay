# PROGRESS

> The agent reads this at the start of every session and updates it at the end of every task.
> Keep it short and current. History lives in git.

**Current phase:** Phase 7 - Production-minded hardening (implementation complete; resilience scenarios explicitly unmeasured)
**Current branch:** `phase-7-hardening`
**Last updated:** 2026-12-22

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

- Implemented Phase 7 hardening: Prometheus metrics and Grafana provisioning, operational alerts/runbooks, bounded retention cleanup and scheduler gauges, SSRF and all-route tenant-isolation integration suites, production Dockerfiles/compose profile, graceful shutdown, backup/restore drill, dashboard query-plan pass, README, k6 scripts, and real local ingestion/burst/backup measurements in `docs/capacity.md`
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

Slow-destination delivery and RabbitMQ/PostgreSQL restart load scenarios are implemented but were not run in this local session because the full worker/receiver stack was not started; `docs/capacity.md` leaves them as not run rather than estimating results.

## Next session start here

Review and merge `phase-7-hardening`; if capacity evidence is needed for slow destinations or dependency restarts, run the existing k6 scripts against the full worker/receiver stack and append only measured output.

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
- [x] Logs and metrics make failures diagnosable
- [x] Docker Compose production-shaped full profile builds and validates
- [x] README explains setup, architecture, API usage, and failure demo

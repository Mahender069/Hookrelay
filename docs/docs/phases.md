# Build Plan — Phases

Eight phases, each a **vertical slice** that works end to end. Every phase has:

- **Milestone** — what you can demo when it's done (and its type: monorepo/Docker, API logic, worker, scheduler, dashboard, testing)
- **Learn first** — one topic to study *before* coding it (system design / tech stack / data structure), with a self-check so you can explain it in an interview
- **Tasks** — ordered, small, each ≈ one commit
- **Tests required**
- **Exit criteria**
- **Agent prompt** — paste into your coding agent to start the phase

## How to run a phase

1. Read the "Learn first" topic. Don't skip it — the agent writes code fast, but *you* have to explain it.
2. Start a fresh agent session. Paste the phase's agent prompt.
3. Agent proposes a plan → you approve → it builds task by task, tests with each.
4. Review the diff. Run the thing by hand. Run the exit-criteria checklist.
5. Ask the agent: *"Explain the three hardest parts of this phase as if I'm being interviewed."* If you can't follow, re-read the code before moving on.
6. Update `PROGRESS.md`, merge the branch, start the next phase in a fresh session.

---

## Phase 0 — Repository & foundations

**Milestone (monorepo + Docker):** `pnpm dev:infra` starts Postgres/RabbitMQ/Redis; API boots and `/health` checks all three; migrations apply.

**Learn first (tech stack):** pnpm workspaces and the "internal packages" pattern (`monorepo-guide.md §1`). *Self-check:* why does `workspace:*` exist? What breaks if `core` imports Prisma?
Also skim: 12-factor config (why env is parsed in one place and fails fast).

**Tasks**
- [ ] Create workspace, root configs, `tsconfig.base.json`, ESLint + Prettier (`monorepo-guide.md §3`)
- [ ] `docker-compose.yml`, `init-test-db.sql`, `.env.example`
- [ ] `packages/config`: Zod env loader (fail fast, list all bad vars)
- [ ] `packages/observability`: Pino logger with redaction; `request-id` middleware
- [ ] `packages/database`: Prisma setup + the full schema from `database.md §2` + raw-SQL migration extras (§3)
- [ ] `apps/api`: Express app factory (`createApp()`), `/health`, error-handler + `AppError`, Zod validate middleware
- [ ] `tests/integration/helpers`: `resetDb`, global setup running migrations on the test DB
- [ ] GitHub Actions workflow (typecheck, lint, test)

**Tests:** health check integration test; env loader unit tests (missing/invalid vars); error-handler maps `AppError` correctly.

**Exit criteria:** `pnpm typecheck && pnpm lint && pnpm test && pnpm test:integration` all green on a clean clone.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/architecture.md, docs/monorepo-guide.md, docs/database.md. We are starting **Phase 0** from docs/phases.md. Propose a plan (files, order, assumptions) before writing code. Do not implement anything from later phases. Check current docs for Prisma/Vitest setup rather than relying on memory.

---

## Phase 1 — Identity & tenants

**Milestone (API logic):** register → login → create API key; one tenant cannot see another's data.

**Learn first (system design + data structure):**
- Authentication vs authorization; multi-tenancy models (shared schema + `organization_id`); why 404-not-403 for foreign IDs.
- **Hash tables / hashing:** why password hashes are slow on purpose (Argon2) but API-key lookups use a fast keyed hash (HMAC) plus a prefix index. *Self-check:* why is a prefix lookup + constant-time compare safer/faster than scanning every key?

**Tasks**
- [ ] `packages/core/ids.ts`: `newPublicId('evt'|'dlv')` (prefix + ULID)
- [ ] Auth module: register (user + org + OWNER in one tx), login, logout, `/me`; Argon2id; sessions table; cookie settings
- [ ] `authenticate-user`, `require-membership` (`X-Organization-Id` + role check), CSRF origin check
- [ ] Organizations & members routes (`api.md §3`) incl. "cannot remove last OWNER"
- [ ] API keys: generate (`hr_live_<prefix>_<secret>`), HMAC hash, show once, list, revoke; `authenticate-api-key`
- [ ] Redis rate limiter for login (per IP + email)

**Tests:** hashing/verify; API-key generate/verify/revoked/expired; session expiry; RBAC matrix (table-driven); **tenant-isolation skeleton** that later phases extend; login doesn't leak whether an email exists.

**Exit criteria:** `api.md §2–3, §7` implemented; tenant test passes for every route built so far.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/architecture.md, docs/api.md (§1–3, §7), docs/security.md (§3–4), docs/database.md. Implement **Phase 1**. Follow the module layout routes→controller→service. Every service takes `organizationId` explicitly. Start with a plan.

---

## Phase 2 — Endpoint management & SSRF protection

**Milestone (API logic):** an org can register endpoints with subscriptions, get a signing secret once, and unsafe URLs are rejected.

**Learn first (system design + data structure):**
- SSRF and DNS rebinding (read the OWASP SSRF cheat sheet from the spec's reading list).
- **Bit manipulation / CIDR:** an IPv4 address is a 32-bit integer; "is this IP in 10.0.0.0/8" is a mask-and-compare. *Self-check:* convert `192.168.1.5` to an integer by hand and test it against `192.168.0.0/16`. Bonus: why a radix trie is the right structure for large CIDR sets.

**Tasks**
- [ ] `core/ip-safety.ts` (blocklist from `security.md §2`, IPv4-mapped unwrapping) + exhaustive unit tests
- [ ] `core/url-safety.ts` (`validateEndpointUrl`) + DNS resolution step for registration-time check
- [ ] Secret generation (`whsec_…`) + AES-256-GCM encrypt/decrypt helper (`security.md §3`)
- [ ] Endpoint CRUD, soft disable, subscription replace, rotate-secret (`api.md §4`)
- [ ] Audit log writes for rotate-secret

**Tests:** big table-driven IP/URL tests (decimal/hex/octal forms, IPv6, mapped addresses); secret returned only at create/rotate; ciphertext ≠ plaintext and round-trips; role enforcement; tenant isolation for endpoints.

**Exit criteria:** every blocked-range case in `security.md §2` has a failing-then-passing test.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/api.md §4, docs/security.md §2–3, docs/delivery-engine.md §7. Implement **Phase 2**. Put all IP/URL logic in `packages/core` as pure functions (DNS resolver injected). Do not implement outbound HTTP yet. Plan first.

---

## Phase 3 — Event ingestion (transactional outbox)

**Milestone (API logic):** `POST /events` returns `202`; event + deliveries + outbox rows exist atomically; duplicates are handled.

**Learn first (system design + data structure):**
- The **dual-write problem** and the **transactional outbox** (`SPEC §8`); isolation levels and what a unique index does under concurrency.
- **Hash maps & token buckets:** idempotency as a hash lookup; rate limiting with a token bucket (refill math). *Self-check:* explain why two concurrent requests with the same idempotency key can't both create an event.

**Tasks**
- [ ] `contracts`: event schema (+ size limits); canonical JSON + `sha256` request hash
- [ ] `events.service.ingest()` — the single transaction in `api.md §5`
- [ ] API-key auth + Redis token-bucket limiter (fail-open) on ingestion
- [ ] `GET /events`, `GET /events/:id` with keyset pagination (`database.md §4.7`)
- [ ] Idempotency TTL cleanup stub (full cleanup job in Phase 7)

**Tests:** atomicity (force failure mid-tx ⇒ nothing persisted); same key+body (sequential **and** `Promise.all`); same key + different body ⇒ 409; zero matching endpoints ⇒ 202, 0 deliveries; payload too large ⇒ 413; inactive endpoints skipped; tenant isolation.

**Exit criteria:** SPEC §3.2 example works with curl; DB shows event, N deliveries (`PENDING`), N outbox rows.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/api.md §5, docs/database.md §4.7, docs/delivery-engine.md §10, docs/architecture.md §3.1. Implement **Phase 3**. The API must never talk to RabbitMQ. Write the concurrency idempotency test first. Plan first.

---

## Phase 4 — Queue & first delivery

**Milestone (worker):** an accepted event is delivered asynchronously, signed, to the local receiver, and the attempt is recorded.

**Learn first (system design + data structure):**
- Message queues: at-least-once, acks/nacks, prefetch, backpressure, publisher confirms, dead-letter exchanges.
- **Queues / producer–consumer:** a queue is FIFO; what changes when many consumers share it (no global ordering). *Self-check:* what happens if a consumer crashes after the HTTP call but before ack? Why is that OK here?

**Tasks**
- [ ] `worker/queues`: connection w/ reconnect, topology declaration (`delivery-engine.md §2`), message schema in `contracts`
- [ ] Outbox publisher (`§1`): claim, confirm, mark published, release with backoff
- [ ] `core/signing.ts` + tests
- [ ] `http-delivery.service.ts`: safe client (`§7`), timeouts, response excerpt, error mapping
- [ ] Consumer (`§3`): claim → load fresh → attempt → `completeAttempt` (guarded) → ack; graceful shutdown
- [ ] `tools/receiver-sim` with `/ok`, signature verification, `/received`
- [ ] Delivery & attempts read APIs (`api.md §6`, read-only for now)

**Tests:** publisher publishes+marks (and re-publishes after simulated crash); duplicate message ⇒ one attempt; concurrent claim ⇒ one winner; attempt row exists **before** ack; e2e: event → receiver sees valid signature; SSRF block integration test (private IP resolver).

**Exit criteria:** SPEC demo steps 1–7 work locally with three terminals (api, publisher, consumer) + receiver-sim.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/delivery-engine.md §1–4, §6–7, docs/database.md §4.1–4.3, docs/architecture.md §3.2–3.3, docs/testing.md §6. Implement **Phase 4**. Never hold a DB transaction during the HTTP request. Verify amqplib confirm-channel and undici `lookup` APIs against the installed versions' docs. Plan first.

---

## Phase 5 — Reliability (retries, recovery, replay)

**Milestone (scheduler):** a flaky receiver is retried with jitter and eventually succeeds; exhausted deliveries can be replayed; crashes don't strand work.

**Learn first (system design + data structure):**
- Retry strategies: exponential backoff, full jitter, retry budgets, `Retry-After`; leases vs locks; state machines.
- **Priority queue / min-heap:** "next due retry" is a priority queue keyed by `next_attempt_at`. Why we use a DB index (`idx_deliveries_due`) instead of an in-memory heap. *Self-check:* what would you lose if the scheduler held retries in memory and crashed?

**Tasks**
- [ ] `core/retry-policy.ts`: `classifyStatus`, `classifyError`, `backoffDelayMs`, `parseRetryAfter`, `decideNext` (all pure)
- [ ] `core/delivery-state.ts`: transition table + `canTransition`
- [ ] Wire `decideNext` into `completeAttempt`
- [ ] Scheduler: due-retry loop, lease reaper (synthetic `LEASE_EXPIRED` attempts), PENDING sweeper (`§8`)
- [ ] Poison-message handling → DLQ; delivery limit on the quorum queue
- [ ] Replay/cancel APIs + audit log (`§9`); bulk `replay-failed` (capped)
- [ ] Receiver-sim: `/flaky`, `/slow`, `/status/:code`, `/redirect`, `/drop`

**Tests:** the entire failure-recipe table in `testing.md §6`; backoff property tests; full transition table; replay keeps attempt history and numbers continue.

**Exit criteria:** SPEC demo steps 8–13 work; killing the consumer mid-request leaves no delivery stuck forever.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/delivery-engine.md (all), docs/database.md §4, docs/testing.md §6. Implement **Phase 5**. Write the failure-injection tests before the implementation of each loop. All time/randomness injected. Plan first.

---

## Phase 6 — Dashboard

**Milestone (dashboard):** a developer can operate the system without touching the database.

**Learn first (tech stack + system design):**
- React data fetching with TanStack Query (caching, invalidation), cookie-based auth from an SPA, CSRF header.
- **Pagination strategies:** offset vs keyset — why `OFFSET 100000` is slow and keyset isn't. *Self-check:* write the keyset `WHERE` clause for `(created_at, id)` DESC from memory.

**Tasks**
- [ ] Vite + React Router skeleton, API client (adds `X-Organization-Id`, `X-Requested-With`), auth guard, org switcher
- [ ] Login/register pages
- [ ] Endpoints: list, create (one-time secret modal with warning), edit, subscriptions, enable/disable, rotate secret
- [ ] Events explorer (filters, keyset "load more", JSON viewer with size guard) → event detail with deliveries
- [ ] Deliveries list + detail with attempt timeline, replay/cancel (confirm dialogs)
- [ ] API keys page (one-time reveal)
- [ ] Overview: analytics APIs (`api.md §8`) + charts; clear empty/loading/error states
- [ ] Timestamps local with UTC on hover

**Tests:** API contract tests for analytics; component tests for secret-once modal and replay confirmation; one Playwright smoke flow (optional).

**Exit criteria:** SPEC §15 screens exist; nothing exposes a secret after its one-time display.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/api.md, SPEC §15 and §15.7. Implement **Phase 6** in `apps/dashboard` using only the documented API. If an endpoint is missing, stop and propose an addition to docs/api.md first. Plan first.

---

## Phase 7 — Production-minded hardening

**Milestone (Docker + testing):** documented capacity, failure behavior, alerts, and a repeatable deployment.

**Learn first (system design + data structure):**
- Observability (logs/metrics/traces; RED & USE methods), capacity planning, backpressure.
- **Percentiles & histograms:** why averages hide tail latency; how Prometheus histogram buckets approximate p95/p99. *Self-check:* explain p99 latency to a non-engineer.

**Tasks**
- [ ] Prometheus metrics (`operations.md §1`) + Grafana dashboard JSON in `infra/grafana`
- [ ] Alerts + runbooks (`operations.md`)
- [ ] Cleanup jobs (retention, expired sessions/idempotency keys) in batches
- [ ] Composite tenant FKs (optional hardening) + `EXPLAIN ANALYZE` pass on dashboard queries
- [ ] Full SSRF suite; tenant-isolation suite across **all** routes
- [ ] k6 scripts: ingestion throughput, slow destinations, burst, RabbitMQ/Postgres restart during load
- [ ] Production Dockerfiles (multi-stage), compose profile for the full stack, graceful shutdown verified
- [ ] Backup + restore drill documented
- [ ] README: setup, architecture, API usage, failure demo script (`tools/demo`)

**Tests:** load/resilience results recorded in `docs/capacity.md` (p50/p95/p99, queue lag, recovery time).

**Exit criteria:** SPEC §21 Definition of Done fully checked.

**Agent prompt**
> Read AGENT.md, PROGRESS.md, docs/operations.md, docs/security.md, docs/testing.md. Implement **Phase 7** item by item. For load tests, report real measured numbers — don't invent any. Plan first.

---

## Interview readiness checklist (after Phase 7)

Be able to explain, without notes: why `202`; why Postgres is the source of truth; how the outbox prevents lost work; why duplicates are expected and where each is absorbed (`delivery-engine.md §10`); why at-least-once not exactly-once; how leases and the reaper recover crashes; why the sweeper exists; how SSRF/DNS-rebinding is prevented; how tenant isolation is enforced and tested; how replay preserves history; what you'd change at 100× scale (`architecture.md §8`).

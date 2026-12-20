# Architecture

How HookRelay's parts fit together. Product intent is in `SPEC.md`; hard decisions that differ from it are in `decisions.md`. Detailed algorithms are in `delivery-engine.md`.

---

## 1. Shape: modular monolith + separate worker processes

One repo, shared domain code, **five runtime processes** that scale independently. Not microservices.

```mermaid
flowchart LR
    subgraph Clients
      APP[Customer backend]
      WEB[React dashboard]
    end

    subgraph Processes
      API[api<br/>Express]
      PUB[publisher<br/>outbox → RabbitMQ]
      CON[consumer<br/>delivery worker]
      SCH[scheduler<br/>retry + reaper + sweeper]
    end

    subgraph Infra
      PG[(PostgreSQL<br/>source of truth)]
      MQ[(RabbitMQ)]
      RD[(Redis)]
    end

    DEST[Customer webhook endpoints]

    APP -->|POST /events + API key| API
    WEB -->|session cookie| API
    API --> PG
    API --> RD
    PUB --> PG
    PUB --> MQ
    MQ --> CON
    CON --> PG
    CON -->|signed HTTPS POST| DEST
    SCH --> PG
```

### Processes

| Process | Entrypoint | Responsibility | Scale |
|---|---|---|---|
| `api` | `apps/api/src/server.ts` | Auth, tenants, endpoint CRUD, event ingestion, query APIs. **Never talks to RabbitMQ or customer URLs.** | Horizontal |
| `publisher` | `apps/worker/src/publisher.ts` | Claims unpublished outbox rows, publishes to RabbitMQ with confirms, marks published | 1..N (row claiming) |
| `consumer` | `apps/worker/src/consumer.ts` | Consumes `delivery.pending`, claims delivery, performs HTTP attempt, records result | Horizontal (queue consumers) |
| `scheduler` | `apps/worker/src/scheduler.ts` | Three loops: **due-retry** (RETRY_WAIT→PENDING + outbox), **lease reaper** (stuck PROCESSING), **PENDING sweeper** (lost messages). Plus cleanup jobs later. | 1..N (`SKIP LOCKED`) |
| `dashboard` | `apps/dashboard` | React SPA talking to `api` | Static hosting |

In dev, each runs as its own `pnpm dev:*` script. A `pnpm dev:all` helper may start them together, but they remain separate processes with separate failure modes.

---

## 2. Package boundaries

```mermaid
flowchart TD
    api --> contracts
    api --> database
    api --> core
    api --> config
    api --> observability
    worker --> contracts
    worker --> database
    worker --> core
    worker --> config
    worker --> observability
    dashboard --> contracts
    database --> core
    contracts -.->|zod only| X[(no repo deps)]
    core -.->|no I/O| Y[(no repo deps)]
```

Why `packages/core` exists (deviation from the spec's folder tree): the **API** must validate endpoint URLs at registration and the **worker** must validate them at connect time. Retry policy, signing, ID generation and state rules are also used by more than one process. Putting this logic in `core` as *pure functions* means it is shared **and** unit-testable without Docker.

---

## 3. Key flows

### 3.1 Ingestion (API → DB, no broker)

```mermaid
sequenceDiagram
    participant C as Customer
    participant A as API
    participant R as Redis
    participant DB as PostgreSQL
    C->>A: POST /api/v1/events (Bearer key, Idempotency-Key)
    A->>A: authenticate key → organization
    A->>R: rate-limit check
    A->>A: validate body (Zod) + size limit
    A->>DB: BEGIN
    A->>DB: insert idempotency row (ON CONFLICT DO NOTHING)
    A->>DB: insert event
    A->>DB: select active endpoints subscribed to event_type
    A->>DB: insert 1 delivery per endpoint (status PENDING)
    A->>DB: insert 1 outbox row per delivery
    A->>DB: COMMIT
    A-->>C: 202 Accepted {event_id}
```

If the same `Idempotency-Key` + same body arrives again, return the original `event_id` (still `202`). Different body → `409`.

### 3.2 Publish (outbox → RabbitMQ)

```mermaid
sequenceDiagram
    participant P as publisher
    participant DB as PostgreSQL
    participant MQ as RabbitMQ
    loop every poll interval
      P->>DB: claim batch (FOR UPDATE SKIP LOCKED, set lock_token)
      P->>MQ: publish each (persistent) + wait for confirms
      P->>DB: mark published_at WHERE lock_token matches
    end
```

Crash after confirm but before mark ⇒ row is re-published later ⇒ **duplicate message**. This is expected; the consumer is idempotent.

### 3.3 Delivery attempt

```mermaid
sequenceDiagram
    participant MQ as RabbitMQ
    participant W as consumer
    participant DB as PostgreSQL
    participant D as Customer endpoint
    MQ->>W: delivery.requested {delivery_id}
    W->>DB: claim: PENDING→PROCESSING (+lease), attempt_count+1
    alt 0 rows claimed
      W->>MQ: ack (duplicate / already handled)
    else claimed
      W->>DB: load delivery + event + endpoint (fresh config)
      W->>D: signed POST (SSRF-safe client, timeout, no redirects)
      D-->>W: status / timeout / error
      W->>DB: TX: insert attempt + move to SUCCEEDED | RETRY_WAIT | FAILED
      W->>MQ: ack
    end
```

### 3.4 Retry

`RETRY_WAIT` rows carry `next_attempt_at`. The **scheduler** selects due rows (`SKIP LOCKED`), moves them to `PENDING`, and inserts a new outbox row in the same transaction. From there it's the normal publish → consume path. No per-delivery timers in memory.

### 3.5 Replay

User action → guarded `UPDATE` (`FAILED|CANCELLED → PENDING`), extend `max_attempts`, bump `replay_count`, write `audit_logs` row, insert outbox row — one transaction. Old attempts are untouched. Details in `delivery-engine.md §9`.

---

## 4. Failure matrix

What happens when each part dies, and what restores consistency.

| Failure | Effect | Recovery |
|---|---|---|
| RabbitMQ down during ingestion | None — API doesn't use it | Events accepted; outbox rows accumulate |
| RabbitMQ down during publish | Publisher can't confirm | Rows stay unpublished; retried with backoff; alert on `outbox_pending` age |
| Publisher crashes after confirm, before mark | Duplicate message later | Consumer claim is atomic → duplicate is a no-op |
| Message lost inside broker (disk loss etc.) | Delivery stuck `PENDING` | **PENDING sweeper** re-enqueues deliveries `PENDING` too long |
| Consumer crashes mid-HTTP-request | Delivery stuck `PROCESSING`; request may or may not have arrived | **Lease reaper** records synthetic `LEASE_EXPIRED` attempt, moves to `RETRY_WAIT`/`FAILED`; receiver dedupes by IDs |
| Consumer crashes before ack, after DB commit | Message redelivered | Claim fails (not `PENDING`) → ack and drop |
| PostgreSQL down | API 5xx; consumer can't claim/complete | Consumer nacks+requeues with delay (bounded by delivery-limit); resumes when DB returns |
| Redis down | Rate limiting unavailable | **Fail open** for ingestion (log + metric); nothing else depends on Redis |
| Customer endpoint down / slow | Attempts fail | Retry with backoff; eventually `FAILED`; replayable |
| Worker holds lease but is slow past lease | Reaper takes over; original worker's completion guarded by `locked_by` | Original `UPDATE` hits 0 rows → rollback + log `LEASE_LOST` (possible duplicate HTTP request; acceptable) |
| Poison / malformed message | Cannot parse | `nack(requeue=false)` → DLQ `delivery.dead`; inspect manually |

---

## 5. Consistency & concurrency rules

1. **State lives in Postgres.** Messages carry only `{message_id, message_type, delivery_id, created_at}`.
2. **All coordination is row-level**: `FOR UPDATE SKIP LOCKED` for batch claiming; guarded `UPDATE ... WHERE status = X` for transitions; `lock_token` / `locked_by` to prove ownership.
3. **Leases, not locks held across I/O.** Never hold a DB transaction open during an HTTP request. Claim (short tx) → HTTP (no tx) → complete (short tx).
4. **Lease duration** = `endpoint.timeout_ms + DELIVERY_LEASE_SLACK_MS`.
5. **Attempt numbers are monotonic** per delivery and never reused (replay continues numbering; see `delivery-engine.md §9`).
6. **At-least-once**: any step can run twice; design each step so a second run is harmless.

---

## 6. Multi-tenancy

- Shared database, shared schema, `organization_id` on every customer-owned table.
- **API key** → exactly one organization (resolved server-side).
- **Dashboard session** → user; the active organization is chosen via `X-Organization-Id` header and **verified against membership + role on every request**.
- Never trust an organization ID from a request body.
- Composite tenant-scoped indexes serve dashboard queries.

---

## 7. Observability hooks (built in from the start)

- Every request gets a `request_id`; it's propagated into logs and returned in error bodies.
- Worker logs carry `delivery_id`, `attempt`, `worker_id`, `message_id`.
- Metrics (low-cardinality labels only): ingested events, delivery outcomes, attempt duration histogram, queue depth, outbox pending + oldest age, due retries, stuck processing. Full list in `operations.md`.

---

## 8. Scaling notes (for the interview, not for v1)

- API: stateless, scale horizontally behind a load balancer.
- Consumers: add instances; tune `WORKER_PREFETCH` per instance. Per-endpoint concurrency limiting (so one slow customer can't hog all workers) is a natural v2 feature — note it, don't build it first.
- Postgres: the hot tables are `deliveries`, `delivery_attempts`, `outbox_messages`. Partition `delivery_attempts` by time and enforce retention before reaching for sharding.
- Publisher/scheduler polling can later be replaced by `LISTEN/NOTIFY` to cut latency.
- Ordering: not guaranteed across events or endpoints (explicit non-goal).

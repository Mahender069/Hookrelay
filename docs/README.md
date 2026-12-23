# HookRelay

Reliable webhook delivery infrastructure: durable event ingestion, asynchronous fan-out, signed requests, retries with backoff and jitter, full attempt history, safe replay, and a dashboard.

**Guarantee:** at-least-once delivery attempts with stable event/delivery IDs. Receivers must be idempotent.

The user-facing setup and operations guide lives in the repository root
[`README.md`](../README.md). This folder contains the detailed architecture,
API, security, testing, delivery-engine, and operations references.

## Architecture in one picture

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

Key ideas: PostgreSQL is the source of truth · transactional outbox → RabbitMQ · lease-based workers · DB-backed retry scheduler · SSRF-safe egress · tenant-scoped everything. Details: [`docs/architecture.md`](docs/architecture.md), [`docs/delivery-engine.md`](docs/delivery-engine.md).

## Quick start

```bash
pnpm install
cp .env.example .env            # dev values; SSRF_ALLOW_PRIVATE=true for local receiver
pnpm dev:infra                  # Postgres, RabbitMQ, Redis
pnpm db:migrate
pnpm dev:api                    # :4000
pnpm dev:publisher
pnpm dev:consumer
pnpm dev:scheduler
pnpm dev:dashboard              # :3000
export RECEIVER_SIM_SECRET="whsec_local-test"
pnpm dev:receiver               # fake customer endpoint on :4100
```

The local development `.env` template includes the receiver simulator secret;
the explicit export above is only needed when starting the receiver outside the
workspace scripts.

The development retry profile uses an 8-attempt budget with a 5-second base delay,
which is intentionally short for demos. For production, use a longer window such as
`RETRY_BASE_DELAY_MS=30000`, `RETRY_MAX_DELAY_MS=3600000`, and
`DEFAULT_MAX_ATTEMPTS=10`.

## Send your first event

```bash
curl -X POST http://localhost:4000/api/v1/events \
  -H "Authorization: Bearer $HOOKRELAY_API_KEY" \
  -H "Idempotency-Key: demo-1" \
  -H "Content-Type: application/json" \
  -d '{"event_type":"payment.succeeded","data":{"payment_id":"p_1","amount":25000,"currency":"INR"}}'
```

The API returns `202 Accepted` with the public event ID and creation timestamp:

```json
{
  "event_id": "evt_01J...",
  "status": "ACCEPTED",
  "created_at": "2026-12-23T10:00:00.000Z"
}
```

Open the dashboard at `http://localhost:3000`, select the organization, and use
Events or Deliveries to inspect the accepted event and its fan-out deliveries.

## Verify a webhook (receiver side)

For a raw-body signature verification example, see
[`docs/delivery-engine.md §6`](docs/delivery-engine.md#6-signing). For a local
receiver, start `pnpm dev:receiver` with `RECEIVER_SIM_SECRET` set and point an
endpoint at `http://localhost:4100/ok` or `/flaky?failFirst=3`.

## Failure demo

Use `POST /flaky?failFirst=3` in the receiver simulator to watch a delivery move
through retry wait and eventually succeed. Exhausted deliveries can be replayed with
`POST /api/v1/deliveries/:deliveryId/replay`; attempt history remains append-only.

## API

See [`docs/api.md`](docs/api.md).

## Testing

```bash
pnpm test                # unit
pnpm test:integration    # needs docker infra running
```

Strategy and failure-injection recipes: [`docs/testing.md`](docs/testing.md).

## Security

SSRF defence, secret handling, tenant isolation: [`docs/security.md`](docs/security.md).

## Operations

Metrics, alerts, runbooks: [`docs/operations.md`](docs/operations.md).

## Capacity & limits

Measured local throughput, slow-destination recovery, dependency-restart
results, and backup/restore timings are recorded in
[`docs/capacity.md`](capacity.md). The RabbitMQ and PostgreSQL restart runs
also document two recovery defects that require follow-up: the consumer did
not resubscribe automatically after a broker reset, and the scheduler stopped
after its first database connection error.

## Design decisions

Where and why this deviates from the original spec: [`docs/decisions.md`](docs/decisions.md).

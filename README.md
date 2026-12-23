# HookRelay

HookRelay is a multi-tenant webhook delivery platform with durable event ingestion, transactional outbox publishing, signed at-least-once delivery, retries, replay, a React dashboard, and operational metrics.

## Quick start

Requirements: Node.js 22+, pnpm 12+, and Docker Desktop.

```bash
pnpm install
copy .env.example .env        # PowerShell; use cp on Unix
pnpm dev:infra
pnpm db:migrate
pnpm dev:api                  # http://localhost:4000
pnpm dev:publisher
pnpm dev:consumer
pnpm dev:scheduler
pnpm dev:dashboard            # http://localhost:3000
```

For a production-shaped local stack, including the API, workers, dashboard,
Prometheus, Grafana, and PostgreSQL exporter:

```bash
docker compose --profile full up --build
```

The API is on `:4000`, the dashboard on `:3000`, Prometheus on `:9090`, and
Grafana on `:3001`. Run migrations once before the full profile:
`pnpm db:migrate`.

## Send an event

Create an API key in the dashboard, then send an event with the raw key shown by
the one-time reveal modal:

```bash
curl -X POST http://localhost:4000/api/v1/events \
  -H "Authorization: Bearer $HOOKRELAY_API_KEY" \
  -H "Idempotency-Key: demo-1" \
  -H "Content-Type: application/json" \
  -d '{"event_type":"payment.succeeded","data":{"payment_id":"p_1","amount":25000}}'
```

The API returns `202 Accepted` after the event, deliveries, and outbox rows are
committed. The publisher and consumer then process the delivery asynchronously.

## Failure demo

Start the receiver simulator with a local signing secret:

```powershell
$env:RECEIVER_SIM_SECRET = 'whsec_local-test'
pnpm dev:receiver
```

Register `http://localhost:4100/flaky?failFirst=3` as an endpoint in development
with `SSRF_ALLOW_PRIVATE=true`. The delivery will record three failed attempts,
enter retry wait, and eventually succeed. A permanently failed delivery can be
replayed from the dashboard or with `POST /api/v1/deliveries/:deliveryId/replay`.

## Operations

- API metrics: `GET http://localhost:4000/metrics`
- Readiness: `GET http://localhost:4000/ready`
- Grafana dashboard: `http://localhost:3001`
- Metrics, alerts, and runbooks: [`docs/docs/operations.md`](docs/docs/operations.md)
- Capacity measurements: [`docs/capacity.md`](docs/capacity.md)
- Backup and restore drill: [`docs/backup-restore.md`](docs/backup-restore.md)

## Testing

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm test:integration       # Docker Postgres, Redis, and RabbitMQ required
pnpm build
```

Load scripts live in `tests/load/` and require k6. They must be run against a
dedicated environment; never point them at production without an approved test
window. Results are recorded only after a real run in `docs/capacity.md`.

## Design and security

- PostgreSQL is the source of truth; RabbitMQ transports work and Redis is a rate-limit cache.
- Delivery is at-least-once, so receivers must deduplicate stable delivery IDs.
- Endpoint URLs are validated at registration and connect time against SSRF and DNS rebinding.
- API keys are HMAC-hashed; signing secrets are encrypted at rest and shown once.

See [`docs/docs/architecture.md`](docs/docs/architecture.md),
[`docs/docs/api.md`](docs/docs/api.md), and
[`docs/docs/security.md`](docs/docs/security.md).

# Operations: Metrics, Alerts, Runbooks

Built incrementally — add metrics as each phase lands, finish dashboards and alerts in Phase 7.

Phase 7 ships the registry at `GET /metrics`, worker registries on their
configured `METRICS_PORT`, Prometheus rules in `infra/prometheus/`, and the
provisioned Grafana dashboard in `infra/grafana/dashboards/`.

---

## 1. Metrics (Prometheus, `prom-client`)

Labels must be **low-cardinality** (status, outcome, queue, process). Never label with event IDs, delivery IDs, URLs, or organization IDs — those go in logs.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hookrelay_events_ingested_total` | counter | `result` (accepted/duplicate/rejected) | Ingestion outcomes |
| `hookrelay_deliveries_total` | counter | `status` (succeeded/failed/cancelled) | Terminal delivery outcomes |
| `hookrelay_delivery_attempts_total` | counter | `outcome`, `error_code` | HTTP attempts |
| `hookrelay_delivery_duration_seconds` | histogram | `outcome` | Outbound request duration |
| `hookrelay_http_request_duration_seconds` | histogram | `route`, `method`, `status_class` | API latency (use route *templates*, not raw paths) |
| `hookrelay_queue_messages` | gauge | `queue` | Queue depth (from RabbitMQ management API / exporter) |
| `hookrelay_outbox_pending` | gauge | — | Unpublished outbox rows |
| `hookrelay_outbox_oldest_age_seconds` | gauge | — | Age of oldest unpublished row |
| `hookrelay_retry_due` | gauge | — | `RETRY_WAIT` rows already due |
| `hookrelay_processing_stuck` | gauge | — | `PROCESSING` past lease expiry |
| `hookrelay_pending_stale` | gauge | — | `PENDING` older than sweep threshold |
| `hookrelay_worker_inflight` | gauge | — | In-flight attempts per consumer |
| `hookrelay_lease_lost_total` | counter | — | Completions rejected by the `locked_by` guard |
| `hookrelay_redis_failopen_total` | counter | — | Rate-limit checks skipped due to Redis outage |

Gauges that need DB queries are computed by the scheduler process on its loop tick, not on scrape.

---

## 2. Alerts

The alert expressions are versioned in `infra/prometheus/alerts.yml`. Thresholds
below are starting points; replace them only with values supported by a real
load/resilience run recorded in `docs/capacity.md`.

| Alert | Condition (starting point) | Severity |
|---|---|---|
| Outbox stuck | `outbox_oldest_age_seconds > 60` for 5 min | page |
| Queue growing | `delivery.pending` depth rising for 15 min | warn |
| Stuck processing | `processing_stuck > 0` for 5 min (reaper not running?) | page |
| Retry scheduler lag | `retry_due > 0` for 5 min | page |
| High failure rate | failed / (succeeded+failed) > 20% for 15 min (platform-wide) | warn |
| DLQ non-empty | `delivery.dead` depth > 0 | warn |
| Worker crash loop | restarts > 3 in 10 min | page |
| DB connections exhausted | pool > 90% | page |
| RabbitMQ unavailable / disk alarm | broker health failing | page |
| API error spike | 5xx rate > 2% for 5 min | page |
| Lease lost | `lease_lost_total` increasing | warn |

Tune thresholds after load testing (Phase 7) and record real numbers in `docs/capacity.md`.

---

## 3. Runbooks

### 3.1 Outbox backlog / publisher not publishing
1. `SELECT count(*), min(created_at) FROM outbox_messages WHERE published_at IS NULL;`
2. Is the publisher process running? Check logs for connection errors.
3. RabbitMQ reachable? Management UI → queues, alarms (disk/memory).
4. Rows with high `publish_attempts` and `last_error` → read the error.
5. Rows with stale `locked_at` are reclaimed automatically after `OUTBOX_CLAIM_TTL_MS`. Restarting the publisher is always safe.

### 3.2 Deliveries stuck in `PROCESSING`
1. `SELECT id, locked_by, lease_expires_at FROM deliveries WHERE status='PROCESSING' AND lease_expires_at < now();`
2. Reaper (scheduler process) must be running — start it. It converts them to `RETRY_WAIT`/`FAILED` with a `LEASE_EXPIRED` attempt.
3. Many stuck rows from one `locked_by` ⇒ that worker crashed or was OOM-killed; check its logs/resources.

### 3.3 Deliveries stuck in `PENDING`
1. `SELECT id, updated_at FROM deliveries WHERE status='PENDING' AND updated_at < now() - interval '10 minutes';`
2. Sweeper should re-enqueue these. If not: is the scheduler running? Is the queue consumer connected?
3. Check `delivery.pending` has consumers (management UI).

### 3.4 RabbitMQ outage
- API keeps accepting events (outbox absorbs). Publisher retries with backoff.
- After recovery: verify queue topology exists (publisher/consumer redeclare on start), watch `outbox_pending` drain, confirm no growth in `pending_stale`.
- If broker data was lost: the **sweeper** re-enqueues `PENDING` deliveries; check `RETRY_WAIT` rows are picked up by the scheduler.

### 3.5 PostgreSQL outage / failover
- API returns 5xx for the duration (expected). Consumers pause (nack+requeue with delay).
- After recovery: reaper handles any deliveries claimed before the outage. Confirm `processing_stuck` returns to 0.

### 3.6 Pausing delivery (incident, bad deploy)
- Stop the **consumer** processes. Messages queue up safely; ingestion continues.
- To pause one customer's endpoint: set `is_active=false` (pending deliveries cancel at attempt time) — or leave active and let them fail/retry if you'd rather not lose them.

### 3.7 Poison messages in `delivery.dead`
- Inspect in the management UI; they failed schema validation or exceeded the delivery limit.
- Identify the `delivery_id` (if parsable) and check its row. Fix cause, then either purge the DLQ message or re-publish via a new outbox row.

### 3.8 Customer endpoint flapping
- Look at attempt history (`error_code`, status, duration). `429` ⇒ they're rate limiting; `TIMEOUT` ⇒ slow; `TLS_ERROR` ⇒ cert problem (permanent until they fix it).
- After they fix it: replay `FAILED` deliveries (single or bulk).

### 3.9 Secret rotation
- **Signing secret** (customer): API `rotate-secret`; customer deploys the new secret; v1 has no overlap, so expect failed signature checks between rotation and their deploy — those deliveries will retry. Prefer rotating right before they deploy.
- **Master encryption key**: add new key version, re-encrypt secrets in a batch job (`secret_key_version` tracks progress), then retire the old key.
- **API key**: create new, update the customer, revoke old.

### 3.10 Backup & restore drill (Phase 7)
- Nightly `pg_dump` (or managed snapshots). Quarterly: restore into a scratch DB, run the app against it, verify counts. Record the date and result here.

---

## 4. Deployment notes (Phase 7)

- Multi-stage Dockerfiles per app; run as non-root; no `.env` baked into images.
- Compose profile `full` runs api, consumer, publisher, scheduler, dashboard + infra.
- Health endpoints: `/health` and `/ready` report DB/Redis/RabbitMQ readiness; use
  the HTTP status (`200`/`503`) for orchestration decisions.
- Graceful shutdown on `SIGTERM` for every process (stop intake → finish in-flight → close connections).
- Production network: worker egress denies private ranges and cloud metadata addresses (defence in depth for SSRF).
- Run migrations as a one-off job before rolling out new app versions; keep migrations backward-compatible for one release.
- `docker compose --profile full up --build` starts the production-shaped local
  stack. The API and workers run as non-root containers; the dashboard is served
  by nginx with SPA fallback.

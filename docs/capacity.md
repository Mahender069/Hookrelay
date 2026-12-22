# Capacity and resilience measurements

This file contains only measurements from real runs. Unmeasured scenarios stay
explicitly marked as not run.

## Environment

- Date: 2026-12-22
- Git source revision: `a82252827eb9ac88dae03ec119a52644518eb919` (Phase 7 working tree)
- Host/CPU/RAM: not measured
- PostgreSQL/RabbitMQ/Redis versions: PostgreSQL 16.16 / RabbitMQ 4.4.2 / Redis 7.4.11
- k6 version: 2.4.0 (`grafana/k6:latest`)
- API target: local API on `:4101`, PostgreSQL test database, no active delivery worker

## Ingestion throughput

| Scenario | Requests | Errors | p50 | p95 | p99 | Rate |
|---|---:|---:|---:|---:|---:|---:|
| Constant arrival, 20 req/s for 10s, 10 preallocated/20 max VUs | 201 | 0 | 162.52 ms | 353.86 ms | 448.38 ms | 19.97 req/s |
| Ramping burst, target 100 req/s for 60s, 20 preallocated/50 max VUs | 2,300 completed; 2,214 dropped | 0 HTTP errors | 985.15 ms | 2.06 s | 2.62 s | 38.34 completed req/s |

## Slow destinations and recovery

| Scenario | Attempts | Terminal state | Queue lag | Recovery time |
|---|---:|---|---:|---:|
| Slow destination | not run | not run | not run | not run |

## Dependency restart resilience

| Scenario | Accepted events lost | Duplicate successful deliveries | Recovery time | Result |
|---|---:|---:|---:|---|
| RabbitMQ restart | not run | not run | not run | Not run |
| PostgreSQL restart | not run | not run | not run | Not run |

## Backup and restore

| Date | Dump duration | Restore duration | Source counts | Restored counts | Result |
|---|---:|---:|---|---|---|
| 2026-12-22 | 1.497 s | 3.019 s | events=2705, deliveries=1, outbox=0 | events=2705, deliveries=1, outbox=0 | PASS |

## Method

The ingestion run used `tests/load/ingest-throughput.js` with `RATE=20`,
`DURATION=10s`, `VUS=10`, and `MAX_VUS=20`. The burst run used
`tests/load/burst.js` with `BURST_RATE=100`, `VUS=20`, and `MAX_VUS=50`.
Both used a real API key and `BASE_URL=http://host.docker.internal:4101/api/v1`.
The k6 summaries were emitted with
`--summary-trend-stats=avg,min,med,max,p(90),p(95),p(99)`.

Slow-destination delivery, RabbitMQ restart, and PostgreSQL restart scenarios
are implemented as scripts but were not run in this session because the full
worker/receiver stack was not started. They remain unmeasured rather than being
filled with estimates.

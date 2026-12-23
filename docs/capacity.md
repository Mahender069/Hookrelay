# Capacity and resilience measurements

This file contains only measurements from real runs. Results below are observed
values from the local full-stack runs on 2026-12-22; no estimates are included.

## Environment

- Date: 2026-12-22 to 2026-12-23
- Git source revision: `21fd49c32ad904338ecd55b88bfe13d7e9af6bb8` plus the runtime-image fixes in this working tree
- Host/CPU/RAM: not measured
- PostgreSQL/RabbitMQ/Redis versions: PostgreSQL 16.16 / RabbitMQ 4.4.2 / Redis 7.4.11
- k6 version: 2.4.0 (`grafana/k6:latest`)
- API target: Dockerized API on `:4000`, with the publisher, consumer, scheduler, and receiver simulator active

## Ingestion throughput

| Scenario | Requests | Errors | p50 | p95 | p99 | Rate |
|---|---:|---:|---:|---:|---:|---:|
| Constant arrival, 20 req/s for 10s, 10 preallocated/20 max VUs | 201 | 0 | 162.52 ms | 353.86 ms | 448.38 ms | 19.97 req/s |
| Ramping burst, target 100 req/s for 60s, 20 preallocated/50 max VUs | 2,300 completed; 2,214 dropped | 0 HTTP errors | 985.15 ms | 2.06 s | 2.62 s | 38.34 completed req/s |

## Slow destinations and recovery

| Scenario | Attempts | Terminal state | Queue lag | Recovery time |
|---|---:|---|---:|---:|
| 10 VUs, 20s, 0.5s think time, receiver `/slow?ms=2000` | 328 | 328 `SUCCEEDED`, 0 failed | 176 broker messages / 154 DB-pending deliveries in the first post-run sample | 19.6s until all 329 fixture deliveries were terminal and the queue was empty |

## Dependency restart resilience

| Scenario | Accepted events lost | Duplicate successful deliveries | Recovery time | Result |
|---|---:|---:|---:|---|
| RabbitMQ restart during 2 VUs / 30s | 0 of 787 observed events | 0 observed before intervention; 469 remained queued | 3.216s broker container restart; application recovery did not complete automatically | **FAIL** - API had 0 HTTP errors, but the consumer stayed at 0 consumers after the broker reset. A manual consumer restart was required to drain the queue. |
| PostgreSQL restart during 2 VUs / 30s | 0 of 793 observed events; 128 requests returned 5xx | 0 before intervention; 1 retry was observed during manual cleanup | 3.113s database container restart; application recovery did not complete automatically | **FAIL** - k6 recorded 13.89% HTTP failures, above the 10% threshold. Publisher/scheduler/consumer restarts were required before the fixture drained. |

## Backup and restore

| Date | Dump duration | Restore duration | Source counts | Restored counts | Result |
|---|---:|---:|---|---|---|
| 2026-12-22 | 1.497 s | 3.019 s | events=2705, deliveries=1, outbox=0 | events=2705, deliveries=1, outbox=0 | PASS |

## Method

The earlier ingestion run used `tests/load/ingest-throughput.js` with `RATE=20`,
`DURATION=10s`, `VUS=10`, and `MAX_VUS=20`. The burst run used
`tests/load/burst.js` with `BURST_RATE=100`, `VUS=20`, and `MAX_VUS=50`.
Both used a real API key and `BASE_URL=http://host.docker.internal:4101/api/v1`.
The k6 summaries were emitted with
`--summary-trend-stats=avg,min,med,max,p(90),p(95),p(99)`.

The slow-destination run used `tests/load/slow-destinations.js` with
`VUS=10`, `DURATION=20s`, `THINK_SECONDS=0.5`, and a real receiver simulator
that delayed each request by 2s. The restart runs used
`tests/load/restart-resilience.js` with `VUS=2` and `DURATION=30s`; the
RabbitMQ and PostgreSQL containers were each restarted during a run. Delivery
counts and queue state were checked directly in PostgreSQL and RabbitMQ after
each run. "Recovery" is marked failed when the service needed a manual worker
restart; the container restart duration is still reported as the measured
dependency restart time.

Operational findings from these runs: the consumer did not re-subscribe after
its RabbitMQ channel closed, and the scheduler's retry loop stopped after its
first Prisma connection error. Those are measured failure modes, not capacity
limits.

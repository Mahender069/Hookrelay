# Testing Guide

Written for someone new to testing a backend system. For HookRelay, the interesting tests are the **failure** tests — "what happens when X dies?" — not the happy path.

---

## 1. The three kinds of tests we write

| Kind | What it proves | Speed | Needs Docker? | Lives in |
|---|---|---|---|---|
| **Unit** | One pure function/rule is correct (backoff math, status classification, signing, IP blocking, state transitions) | ms | No | next to source: `retry-policy.test.ts` |
| **Integration** | Real code + real Postgres/RabbitMQ/Redis work together (ingestion tx, outbox claiming, consumer claim, tenant isolation) | 100s of ms | Yes | `tests/integration/` |
| **End-to-end (e2e)** | Whole system incl. a fake customer receiver: event in → delivery out → retries → replay | seconds | Yes | `tests/e2e/` |
| *(later)* **Load / resilience** | Throughput, latency, recovery after restarting a dependency | minutes | Yes | `tests/load/` (k6) |

Rule of thumb: **push logic into `packages/core` as pure functions** so most of the logic is unit-testable without any infrastructure. Integration tests then only need to prove the wiring and the SQL.

---

## 2. Tooling

- **Vitest** — test runner (`pnpm test`). Works with TypeScript directly.
- **Supertest** — call the Express `app` in-process without opening a port.
- **Real services via Docker Compose** for integration/e2e. A separate database `hookrelay_test` (created by `infra/docker/init-test-db.sql`) so tests never touch dev data.
- No mocking of Postgres or RabbitMQ in integration tests. Mocks are for things you can't run locally (and for injecting failures — see §6).

Vitest config: unit tests run everywhere; integration tests use a separate config/`--project` with a global setup that runs migrations once against `DATABASE_URL_TEST`.

---

## 3. Layout & naming

```
packages/core/src/retry-policy.ts
packages/core/src/retry-policy.test.ts        # unit: next to source
apps/api/src/modules/events/events.service.ts
tests/
  integration/
    helpers/ db.ts  app.ts  factories.ts  rabbit.ts
    ingestion.test.ts
    outbox-publisher.test.ts
    consumer-claim.test.ts
    scheduler.test.ts
    tenant-isolation.test.ts
    ssrf.test.ts
  e2e/
    delivery-happy-path.test.ts
    retry-until-success.test.ts
    replay.test.ts
  load/ ingest.k6.js
```

Test names describe behavior: `it('returns the original event when the same idempotency key and body are sent twice')`.

Structure each test **Arrange → Act → Assert**. One main reason to fail per test.

---

## 4. Your first unit test (pattern to copy)

```ts
// packages/core/src/retry-policy.test.ts
import { describe, it, expect } from 'vitest';
import { backoffDelayMs, classifyStatus } from './retry-policy';

describe('backoffDelayMs', () => {
  const cfg = { baseMs: 5000, maxMs: 60_000 };

  it('never exceeds the exponential ceiling', () => {
    expect(backoffDelayMs(1, cfg, () => 0.999)).toBeLessThanOrEqual(5000);
    expect(backoffDelayMs(3, cfg, () => 0.999)).toBeLessThanOrEqual(20_000);
  });

  it('is capped at maxMs for large attempt numbers', () => {
    expect(backoffDelayMs(30, cfg, () => 0.999)).toBeLessThanOrEqual(60_000);
  });

  it('never returns less than the 1s floor', () => {
    expect(backoffDelayMs(1, cfg, () => 0)).toBe(1000);
  });
});

describe('classifyStatus', () => {
  it.each([
    [200, 'SUCCEEDED'], [204, 'SUCCEEDED'],
    [408, 'RETRYABLE_FAILURE'], [429, 'RETRYABLE_FAILURE'], [503, 'RETRYABLE_FAILURE'],
    [400, 'PERMANENT_FAILURE'], [404, 'PERMANENT_FAILURE'], [301, 'PERMANENT_FAILURE'],
  ])('status %i → %s', (status, outcome) => {
    expect(classifyStatus(status)).toBe(outcome);
  });
});
```

### Time and randomness must be injectable
Functions that need "now" or randomness take them as parameters (`now: Date`, `random: () => number`). That's what makes the tests above deterministic. In services, inject a `Clock` and `Rng` interface; in tests pass fakes. Avoid `vi.useFakeTimers()` in integration tests where real DB timestamps matter — prefer explicit timestamps (`next_attempt_at = now() - interval '1 minute'` set directly in the test).

---

## 5. Integration test pattern

```ts
// tests/integration/ingestion.test.ts (shape)
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { resetDb, createOrgWithKey, createEndpoint } from './helpers/factories';

describe('POST /api/v1/events', () => {
  beforeEach(resetDb);                           // TRUNCATE ... RESTART IDENTITY CASCADE

  it('creates event, one delivery per matching endpoint, and outbox rows atomically', async () => {
    const { apiKey, org } = await createOrgWithKey();
    await createEndpoint(org.id, { subscriptions: ['payment.succeeded'] });
    await createEndpoint(org.id, { subscriptions: ['payment.failed'] });     // must NOT match

    const res = await request(createApp()).post('/api/v1/events')
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ event_type: 'payment.succeeded', data: { amount: 1 } });

    expect(res.status).toBe(202);
    expect(await countDeliveries(org.id)).toBe(1);
    expect(await countOutbox(org.id)).toBe(1);
  });
});
```

Helpers to write in Phase 0/1: `resetDb`, `createOrgWithKey`, `createEndpoint`, `createEvent`, `createDelivery({status, ...})`. Factories produce **valid** rows with overridable fields, so each test states only what it cares about.

Run integration tests serially (`--pool=forks --poolOptions.forks.singleFork` or Vitest's equivalent) because they share one database.

---

## 6. Failure-injection recipes (the tests that make this project impressive)

| Scenario | How to simulate | Must assert |
|---|---|---|
| Duplicate ingestion | Same `Idempotency-Key` + body twice, **and** concurrently (`Promise.all`) | One event row; same `event_id` returned; 0 extra deliveries |
| Same key, different body | Send twice with different `data` | Second ⇒ `409 IDEMPOTENCY_KEY_REUSED` |
| Publisher crash after confirm | Inject a `markPublished` that throws once (or kill the process) | Message published twice; delivery processed **once** |
| Duplicate queue message | Publish the same `delivery_id` message twice | One attempt row; second handler acks without HTTP call |
| Concurrent consumers | Two handlers claim the same delivery via `Promise.all` | Exactly one gets the row |
| Consumer dies mid-request | Claim, then skip completion; set `lease_expires_at` in the past; run reaper | `LEASE_EXPIRED` attempt row; status `RETRY_WAIT` (or `FAILED` if exhausted) |
| Late completion after reaper took over | Reaper runs, then original worker calls `completeAttempt` | 0 rows updated; tx rolled back; no duplicate attempt row |
| Message lost in broker | Delete from queue (purge); leave delivery `PENDING`; age `updated_at` | Sweeper creates a new outbox row; delivery eventually succeeds |
| Receiver returns 500 N times then 200 | `receiver-sim` scripted behavior | N attempts recorded; final `SUCCEEDED`; `next_attempt_at` set between |
| Receiver always 500 | Same | Reaches `FAILED` after `max_attempts`; replay → new attempts numbered N+1… |
| Receiver timeout | Sleep > `timeout_ms` | Attempt `TIMEOUT`, retryable |
| `429` + `Retry-After` | Receiver header | `next_attempt_at` ≥ now + RetryAfter (capped) |
| Receiver redirects to `http://169.254.169.254` | 302 response | Not followed; permanent failure `REDIRECT_NOT_FOLLOWED` |
| Hostname resolves to private IP | Inject resolver | `BLOCKED_DESTINATION`, no socket opened |
| Cross-tenant access | Org B credentials on org A IDs | 404, no state change |
| RabbitMQ restart during traffic | `docker compose restart rabbitmq` in an e2e/load test | No accepted event lost; all deliveries eventually reach a terminal state |
| Postgres restart | Same with `postgres` | API returns 5xx during outage; recovers; no duplicate **successful** deliveries beyond at-least-once |

### Receiver simulator (`tools/receiver-sim`)
A tiny Express app, controllable at runtime:

- `POST /ok` → 200
- `POST /flaky?failFirst=3` → 500 for the first N requests (per delivery ID), then 200
- `POST /slow?ms=10000` → sleeps
- `POST /status/:code` → returns that code (with optional `retryAfter`)
- `POST /redirect?to=…` → 302
- `POST /drop` → destroys the socket
- Records every request (event ID, delivery ID, attempt, signature valid?) at `GET /received` and clears at `DELETE /received`
- Verifies signatures using the shared secret → tests can assert the signature header was valid
- Importable as a library so e2e tests can start it on a random port.

---

## 7. What to test per phase

| Phase | Must have |
|---|---|
| 0 | Health-check integration test; DB helper works |
| 1 | Password hashing, API-key generate/verify, session lifecycle, RBAC matrix, **tenant isolation test skeleton** |
| 2 | URL/IP safety unit tests (big table), endpoint CRUD, secret returned once only, SSRF registration rejections |
| 3 | Ingestion atomicity, idempotency (sequential + concurrent), size limit, zero-subscriber case, rate limit |
| 4 | Topology declaration, publisher publishes + marks, consumer happy path against `receiver-sim`, attempt persisted before ack |
| 5 | Full failure-recipe table above, state-transition table, backoff property tests, replay |
| 6 | API contract tests used by dashboard; dashboard component tests for critical screens (Vitest + Testing Library) |
| 7 | k6 load, SSRF suite, tenant isolation suite across **all** routes, backup/restore drill |

---

## 8. Quality bar

- Don't chase a coverage number. Chase: **every invariant in `AGENT.md §5` has at least one test that would fail if it were broken.**
- A bug found by hand gets a regression test *first*, then the fix.
- Flaky tests are bugs. No `sleep(…)` guessing — poll with a timeout for the condition (`await waitFor(() => deliveryStatus(id) === 'SUCCEEDED', { timeoutMs: 10_000 })`).
- CI (GitHub Actions): service containers for Postgres/RabbitMQ/Redis → `pnpm install --frozen-lockfile` → `typecheck` → `lint` → `test` → `test:integration`.

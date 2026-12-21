# Delivery Engine

The reliability core: outbox, queue, consumer, state machine, retries, signing, safe HTTP, scheduler, replay. SQL for every claim/transition is in `database.md §4`; this file explains the algorithms and who calls what.

Code locations:

```
packages/core/src/            ids.ts  retry-policy.ts  delivery-state.ts  signing.ts  url-safety.ts  ip-safety.ts
apps/worker/src/
  consumer.ts  publisher.ts  scheduler.ts            # process entrypoints
  queues/ connection.ts topology.ts messages.ts
  services/ delivery.service.ts http-delivery.service.ts outbox.service.ts retry.service.ts
```

---

## 1. Outbox publisher

```
loop (setTimeout chain, stops on SIGTERM):
  rows = claimBatch(OUTBOX_BATCH_SIZE, lockToken = uuid())      # database.md §4.1
  if rows empty: sleep(OUTBOX_POLL_INTERVAL_MS); continue
  try:
    for row in rows: channel.publish(exchange, 'delivery.requested', body(row), { persistent: true, messageId: row.id, contentType: 'application/json' })
    await all publisher confirms for this batch
    markPublished(ids, lockToken)
  catch err:
    releaseWithBackoff(ids, lockToken, sanitize(err), backoffSecs(publish_attempts))
    log.warn(...)
```

Rules:
- Use a **confirm channel**. "Published" means the broker confirmed, not that `publish()` returned.
- `mandatory: true` is optional; if used, handle `return` events (unroutable ⇒ topology bug ⇒ alert).
- A crash between confirm and `markPublished` yields a duplicate message later. **By design.**
- Keep the claim short. Never hold the DB transaction open while waiting for confirms (the claim `UPDATE` commits first; the `lock_token`/`locked_at` is the claim).
- If RabbitMQ is down: reconnect with capped exponential backoff; don't crash-loop the process.
- Phase 4 records non-2xx HTTP results and marks the delivery `FAILED`; retry scheduling is wired in Phase 5.

---

## 2. Queue topology & message contract

```
Exchange  hookrelay.events   (topic, durable)
  binding: delivery.requested  →  Queue delivery.pending
Queue     delivery.pending   (durable, quorum; dead-letter-exchange = hookrelay.dlx; delivery limit set)
Exchange  hookrelay.dlx      (direct, durable)  →  Queue delivery.dead (durable)
```

Declare topology idempotently on startup of publisher **and** consumer (`topology.ts`).

Message (`packages/contracts`, validated with Zod on both ends):

```json
{ "message_id": "<outbox row id>", "message_type": "DELIVERY_REQUESTED",
  "delivery_id": "<deliveries.id UUID>", "created_at": "…" }
```

Never put payloads, secrets, URLs or API keys in a message.

---

## 3. Consumer lifecycle

```ts
// apps/worker/src/consumer.ts  (shape, not drop-in code)
channel.prefetch(WORKER_PREFETCH);
channel.consume('delivery.pending', (msg) => void handle(msg), { noAck: false });

async function handle(msg: ConsumeMessage) {
  const parsed = DeliveryRequestedSchema.safeParse(safeJson(msg.content));
  if (!parsed.success) return channel.nack(msg, false, false);          // poison → DLQ

  try {
    const claimed = await deliveries.claim(parsed.data.delivery_id, workerId);   // database.md §4.2
    if (!claimed) return channel.ack(msg);                                       // duplicate / terminal / not ours

    const ctx = await deliveries.loadForAttempt(claimed.id);                     // delivery + event + endpoint (FRESH config)
    if (!ctx.endpoint.isActive) {
      await deliveries.cancelBecauseEndpointDisabled(claimed.id, workerId);
      return channel.ack(msg);
    }

    const result = await attemptHttp(ctx);        // NEVER throws; every error becomes an AttemptResult
    const decision = decideNext({ result, attemptCount: ctx.delivery.attemptCount,
                                  maxAttempts: ctx.delivery.maxAttempts, now: clock.now(), random: rng });
    await deliveries.completeAttempt({ ctx, result, decision, workerId });       // one tx, guarded; database.md §4.3
    channel.ack(msg);
  } catch (err) {
    // Infrastructure failure (DB down etc.). Do NOT ack.
    log.error({ err, messageId: msg.properties.messageId }, 'handler infrastructure error');
    await sleep(infraErrorDelayMs);
    channel.nack(msg, false, true);               // requeue; delivery-limit eventually dead-letters
  }
}
```

Why dropping/requeueing is safe: if we claimed but then died, the delivery sits in `PROCESSING` and the **reaper** recovers it. If we never claimed, the message is simply redelivered.

Rules:
- Hold **no DB transaction** during the HTTP request.
- Track in-flight handlers; on `SIGTERM`: `channel.cancel(consumerTag)` → wait for in-flight (timeout = max endpoint timeout + slack) → close channel/connection → `prisma.$disconnect()`.
- `workerId` = `${hostname}:${pid}:${shortRandom}`; logged on every line.

---

## 4. State machine

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> PROCESSING: consumer claim
    PROCESSING --> SUCCEEDED: 2xx
    PROCESSING --> RETRY_WAIT: retryable failure, attempts left
    PROCESSING --> FAILED: permanent failure / attempts exhausted
    PROCESSING --> RETRY_WAIT: reaper (lease expired, attempts left)
    PROCESSING --> FAILED: reaper (lease expired, exhausted)
    RETRY_WAIT --> PENDING: scheduler (due)
    PENDING --> CANCELLED: user / endpoint disabled
    RETRY_WAIT --> CANCELLED: user
    FAILED --> PENDING: replay
    CANCELLED --> PENDING: replay
```

| From → To | Actor | Guard (in the `WHERE`) |
|---|---|---|
| PENDING → PROCESSING | consumer | `status='PENDING'` |
| PROCESSING → SUCCEEDED / RETRY_WAIT / FAILED | consumer | `status='PROCESSING' AND locked_by = me` |
| PROCESSING → RETRY_WAIT / FAILED | reaper | `status='PROCESSING' AND lease_expires_at < now()` (row-locked) |
| RETRY_WAIT → PENDING | scheduler | `status='RETRY_WAIT' AND next_attempt_at <= now()` |
| PENDING/RETRY_WAIT → CANCELLED | API / consumer | `status IN (…)` |
| FAILED/CANCELLED → PENDING | API (replay) | `status IN ('FAILED','CANCELLED')` |

`packages/core/src/delivery-state.ts` exports `canTransition(from, to)` and the pure `decideNext(...)`. Unit-test the full transition table (every legal and illegal pair).

`SUCCEEDED` is terminal in v1 (no replay of successes).

---

## 5. Retry policy

### 5.1 Classification (`retry-policy.ts`, pure)

| Result | Outcome |
|---|---|
| `2xx` | `SUCCEEDED` |
| `408`, `425`, `429`, any `5xx` | `RETRYABLE_FAILURE` |
| `3xx` | `PERMANENT_FAILURE` (`error_code: REDIRECT_NOT_FOLLOWED`) |
| other `4xx` | `PERMANENT_FAILURE` |
| timeout (connect/headers/total) | `RETRYABLE_FAILURE` (`TIMEOUT`) |
| connection refused/reset, DNS temporary failure | `RETRYABLE_FAILURE` (`CONNECTION_ERROR`, `DNS_TEMP`) |
| DNS NXDOMAIN | `RETRYABLE_FAILURE` for the first few attempts is acceptable; default: retryable |
| blocked destination (SSRF) / invalid URL | `PERMANENT_FAILURE` (`BLOCKED_DESTINATION`) |
| TLS certificate error | `PERMANENT_FAILURE` (`TLS_ERROR`) |

Table-driven unit tests: one row per case above.

### 5.2 Backoff with full jitter

```ts
export function backoffDelayMs(attemptNumber: number, cfg: { baseMs: number; maxMs: number }, random: () => number): number {
  const ceiling = Math.min(cfg.maxMs, cfg.baseMs * 2 ** (attemptNumber - 1));
  return Math.max(1000, Math.floor(random() * ceiling));   // floor of 1s avoids hot-looping on a ~0 jitter roll
}
```

`random` is injected (tests pass a fake). Property test: result is always within `[1000, min(maxMs, base·2^(n-1))]`.

### 5.3 `Retry-After`

On `429` (and `503`): parse integer seconds or HTTP-date; ignore invalid values; `delay = clamp(max(backoff, retryAfter), 0, RETRY_MAX_DELAY_MS)`.

### 5.4 `decideNext`

```
SUCCEEDED                         → { status: SUCCEEDED }
PERMANENT_FAILURE                 → { status: FAILED }
RETRYABLE and attemptCount < max  → { status: RETRY_WAIT, nextAttemptAt: now + delay }
RETRYABLE and attemptCount >= max → { status: FAILED }
```

### 5.5 Defaults and the retry window

Dev defaults (`RETRY_BASE_DELAY_MS=5000`, 8 attempts) give a **retry window of only ~10 minutes worst case** — great for demos, too short for real customers. Provide a "production profile" (e.g. base 30 s, cap 1 h, 8–10 attempts ≈ hours) in `.env.example` comments and README. Per-endpoint policies are a later table (`endpoint_retry_policies`).

---

## 6. Signing

Serialize **once**, sign that exact string, send that exact string.

```ts
// packages/core/src/signing.ts
import { createHmac, timingSafeEqual } from 'node:crypto';

export function signPayload(secret: string, timestampSec: number, rawBody: string): string {
  const mac = createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex');
  return `v1=${mac}`;
}

export function verifySignature(secret: string, timestampSec: number, rawBody: string, header: string, toleranceSec = 300, nowSec = Date.now() / 1000): boolean {
  if (Math.abs(nowSec - timestampSec) > toleranceSec) return false;
  const expected = Buffer.from(signPayload(secret, timestampSec, rawBody));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
```

Worker flow: `body = JSON.stringify(envelope)` → `timestamp = now` → `signature = signPayload(secret, timestamp, body)` → send `body` as the request body, unchanged. A fresh timestamp/signature on every attempt is correct.

Note: `payload` is stored as `JSONB`, which normalizes key order. That's fine — you sign whatever bytes you send on each attempt.

Secrets: format `whsec_<base64url 32 random bytes>`; encrypted at rest with AES-256-GCM (`security.md §3`); decrypted only inside the worker immediately before signing; never logged.

**Receiver example** (ship in `tools/receiver-sim` and the README):

```ts
app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const ts = Number(req.header('X-HookRelay-Timestamp'));
  const sig = req.header('X-HookRelay-Signature') ?? '';
  const raw = req.body.toString('utf8');                       // RAW body, not re-serialized JSON
  if (!verifySignature(process.env.WEBHOOK_SECRET!, ts, raw, sig)) return res.sendStatus(400);
  const eventId = req.header('X-HookRelay-Event-ID')!;
  // one DB transaction: INSERT processed_event(eventId) ON CONFLICT DO NOTHING; if inserted → do the business work
  res.sendStatus(200);
});
```

---

## 7. Safe outbound HTTP (`http-delivery.service.ts`)

Never use bare `fetch`/axios for customer URLs. Requirements:

1. Re-validate the URL (scheme, no userinfo, host present) with `core/url-safety` **before** connecting.
2. Resolve DNS yourself and classify **every** returned address with `core/ip-safety` (blocklist in `security.md §2`). If any is blocked ⇒ `BLOCKED_DESTINATION` (permanent).
3. **Connect to the validated IP**, not "resolve, check, then let the HTTP client resolve again" (that's the DNS-rebinding hole). With `undici`, supply a custom `connect.lookup` on the `Agent` that does the resolution + validation and returns only validated addresses; the hostname stays in the request for TLS/SNI/`Host`.
   > Check the installed `undici` and Node versions for the exact `lookup` callback signature (it differs when `options.all` is true). Write a test with an injected resolver that returns `127.0.0.1` and assert the request is blocked.
4. `maxRedirections: 0` (don't follow). A `3xx` is a permanent failure.
5. Timeouts: connect, headers, body, and an overall deadline = `endpoint.timeout_ms` (use `AbortSignal.timeout`).
6. Read at most `RESPONSE_EXCERPT_MAX_BYTES` of the response body, then abort/discard the rest. Store as UTF-8-safe text; strip control characters.
7. Persist only allowlisted request/response headers (`content-type`, `content-length`, `retry-after`, `date`, `server`, `x-request-id`).
8. Map every failure into a stable `error_code` (`TIMEOUT`, `CONNECTION_REFUSED`, `CONNECTION_RESET`, `DNS_TEMP`, `DNS_NOT_FOUND`, `TLS_ERROR`, `BLOCKED_DESTINATION`, `REDIRECT_NOT_FOLLOWED`…). `error_message` is sanitized (no internal IPs, no stack traces).
9. Dev only: `SSRF_ALLOW_PRIVATE=true` bypasses step 2 so the local receiver works. The process **must refuse to start** if this is true while `NODE_ENV=production`.

---

## 8. Scheduler process (three loops)

All loops: `setTimeout` chain, batch-bounded, `SKIP LOCKED`, graceful stop.

| Loop | Interval | Does | SQL |
|---|---|---|---|
| **Due retries** | `SCHEDULER_POLL_INTERVAL_MS` | `RETRY_WAIT` due → `PENDING` + outbox row (one tx) | `database.md §4.4` |
| **Lease reaper** | ~10 s | Expired `PROCESSING` → synthetic `LEASE_EXPIRED` attempt → `RETRY_WAIT` or `FAILED` | `§4.5` |
| **PENDING sweeper** | ~60 s | `PENDING` for > 5 min with no unpublished outbox ⇒ new outbox row (covers messages lost in the broker) | `§4.6` |

Each loop exposes a gauge (`retry_due`, `processing_stuck`, `pending_stale`) and logs how many rows it touched.

Later (Phase 7): cleanup jobs (retention), expired sessions/idempotency keys.

Why a DB index instead of an in-memory timer heap: the "next due delivery" structure *is* a priority queue ordered by `next_attempt_at`; `idx_deliveries_due` is that heap, but durable, inspectable, and shared by every scheduler instance.

---

## 9. Replay & cancel

**Replay** (`FAILED` or `CANCELLED` → `PENDING`), one transaction:

```
UPDATE deliveries
SET status='PENDING',
    max_attempts = attempt_count + $DEFAULT_MAX_ATTEMPTS,   -- give it a fresh budget…
    replay_count = replay_count + 1,                        -- …but keep attempt numbering monotonic
    next_attempt_at = NULL, failed_at = NULL, updated_at = now()
WHERE id=$1 AND organization_id=$2 AND status IN ('FAILED','CANCELLED')
RETURNING *;
-- 0 rows → 409 STATE_CONFLICT
INSERT outbox_messages (...);
INSERT audit_logs (action='delivery.replay', actor_user_id, target_id, metadata={previous_status, replay_count});
```

Why not reset `attempt_count` to 0: `(delivery_id, attempt_number)` is unique and attempts are append-only; resetting would collide with old rows. Continuing the numbering also makes the timeline read naturally ("attempt 9 was the first replay attempt").

**Cancel** (`PENDING`/`RETRY_WAIT` → `CANCELLED`): guarded `UPDATE`; audited. A message still in the queue for a cancelled delivery is dropped by the consumer (claim fails).

**Bulk replay** (`replay-failed`): same logic in batches, hard cap per call, single audit entry with the count.

---

## 10. Idempotency summary (where duplicates are absorbed)

| Duplicate source | Absorbed by |
|---|---|
| Client retries `POST /events` | `idempotency_keys` unique `(organization_id, key)` + request hash |
| Publisher re-publishes after crash | Consumer claim `WHERE status='PENDING'` |
| Broker redelivers after consumer crash | Same claim guard |
| Reaper + slow worker both finish | `locked_by` guard on completion → loser rolls back |
| Retried HTTP request after lost response | **Receiver** dedupes via `X-HookRelay-Event-ID` / `Delivery-ID` |

There is no exactly-once. There is *durable, retryable, at-least-once* with stable IDs.

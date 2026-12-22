# API Contract

All customer-facing routes live under `/api/v1`. This file is the contract the API, dashboard and tests are built against. Change it **before** changing behavior.

---

## 1. Conventions

- JSON in/out, `snake_case` field names, ISO-8601 UTC timestamps.
- Every response carries `X-Request-Id`. Every error body includes it.
- Lists are **cursor-paginated** (keyset on `created_at, id`). No unbounded `GET`.
- Public IDs: events `evt_…`, deliveries `dlv_…` (ULID-based). Other resources use UUIDs.
- Request body size limit: `MAX_EVENT_BYTES` (default 256 KiB) on ingestion; 64 KiB elsewhere.
- Validation happens with Zod schemas from `@hookrelay/contracts`; the same schemas type the dashboard.

### Success shapes

```json
// single resource
{ "data": { ... } }

// list
{ "data": [ ... ], "page": { "next_cursor": "eyJj...", "has_more": true } }
```

Ingestion `202` is the exception: `{ "event_id": "evt_…", "status": "ACCEPTED", "created_at": "…" }` (as in SPEC §3.2).

### Error shape

```json
{ "error": { "code": "IDEMPOTENCY_KEY_REUSED", "message": "…", "request_id": "req_…", "details": [] } }
```

`details` is optional (Zod issues for validation errors: `[{ "path": "data.amount", "message": "…" }]`).

### Error codes

| Code | HTTP | When |
|---|---|---|
| `BAD_REQUEST` | 400 | Malformed JSON / unreadable body |
| `VALIDATION_ERROR` | 422 | Well-formed but fails schema or business validation |
| `UNAUTHENTICATED` | 401 | Missing/invalid/expired/revoked credential |
| `FORBIDDEN` | 403 | Authenticated but role/membership insufficient |
| `NOT_FOUND` | 404 | Not found **within the caller's tenant** (also used for other tenants' IDs — don't leak existence) |
| `IDEMPOTENCY_KEY_REUSED` | 409 | Same key, different body |
| `STATE_CONFLICT` | 409 | e.g. replaying a delivery that isn't `FAILED`/`CANCELLED` |
| `PAYLOAD_TOO_LARGE` | 413 | Over size limit |
| `ENDPOINT_URL_REJECTED` | 422 | SSRF/URL policy failure (`details` says which rule, without leaking internals) |
| `RATE_LIMITED` | 429 | Includes `Retry-After` header |
| `INTERNAL` | 500 | Unexpected; message is generic, details only in logs |

---

## 2. Authentication & authorization

Two credential types. A route accepts exactly the types listed in the matrix.

| Credential | How | Resolves to |
|---|---|---|
| **API key** | `Authorization: Bearer hr_live_<secret>` | exactly one organization |
| **Session** | HttpOnly, Secure, SameSite=Lax cookie `hr_session` | a user; org chosen by `X-Organization-Id` header, verified against membership on every request |

CSRF for cookie-authenticated mutating requests: require `Origin` header ∈ allowlist (`DASHBOARD_ORIGIN`) **and** a custom header (`X-Requested-With: hookrelay-dashboard`). Bearer-key requests are not subject to CSRF checks.

### Route × credential matrix

| Route group | API key | Session |
|---|---|---|
| `POST /events` | ✅ | ❌ (v1) |
| `/auth/*`, `/me` | ❌ | ✅ (register/login unauthenticated) |
| `/organizations*`, `/members*` | ❌ | ✅ |
| `/endpoints*`, `/events` (GET), `/deliveries*`, `/api-keys*`, `/analytics*` | ❌ | ✅ |

### Roles (session routes)

| Action | VIEWER | DEVELOPER | ADMIN | OWNER |
|---|:-:|:-:|:-:|:-:|
| View endpoints / events / deliveries / analytics | ✅ | ✅ | ✅ | ✅ |
| Create / edit endpoints & subscriptions | ❌ | ✅ | ✅ | ✅ |
| Rotate endpoint secret | ❌ | ❌ | ✅ | ✅ |
| Replay / cancel deliveries | ❌ | ✅ | ✅ | ✅ |
| Create / revoke API keys | ❌ | ❌ | ✅ | ✅ |
| Manage members & roles | ❌ | ❌ | ✅ (not OWNER) | ✅ |
| Delete org / transfer ownership | ❌ | ❌ | ❌ | ✅ |

Role checks live in `require-membership.ts` (`requireRole('ADMIN')`), not inside services' business logic.

---

## 3. Auth, organizations, members

| Method | Route | Notes |
|---|---|---|
| POST | `/auth/register` | `{ name, email, password, organization_name }` → creates user + org + OWNER membership in one tx; sets session cookie |
| POST | `/auth/login` | `{ email, password }` → session cookie. Same error for unknown email and wrong password. Rate-limited per IP + email |
| POST | `/auth/logout` | Deletes session row, clears cookie |
| GET | `/me` | Current user + memberships (`organization_id`, `name`, `role`) |
| POST | `/organizations` | Create another org (caller becomes OWNER) |
| GET | `/members` | Members of the active org |
| POST | `/members` | `{ email, role }` — adds an **existing** user (invitation emails are out of scope for v1) |
| PATCH | `/members/:memberId` | Change role (cannot demote last OWNER) |
| DELETE | `/members/:memberId` | Remove (cannot remove last OWNER) |

Password rules: min 10 chars, max 128; Argon2id; compare in constant time; no password in any log.

---

## 4. Endpoints (destinations)

| Method | Route | Purpose |
|---|---|---|
| POST | `/endpoints` | Register destination |
| GET | `/endpoints` | List (filter `is_active`) |
| GET | `/endpoints/:endpointId` | Get + subscriptions + recent delivery health |
| PATCH | `/endpoints/:endpointId` | Update `name`, `url`, `timeout_ms`, `is_active` |
| DELETE | `/endpoints/:endpointId` | **Soft** disable (`is_active=false`, `disabled_at`) |
| PUT | `/endpoints/:endpointId/subscriptions` | Replace subscription set |
| POST | `/endpoints/:endpointId/rotate-secret` | New secret, returned once |
| POST | `/endpoints/:endpointId/replay-failed` | Optional bulk replay, capped (e.g. 100 per call) |

**Create request**

```json
{
  "name": "ShopKart payment notifications",
  "url": "https://shopkart.example.com/webhooks/hookrelay",
  "timeout_ms": 5000,
  "subscriptions": ["payment.succeeded", "payment.failed"]
}
```

**Create response `201`** — the only time the secret is ever returned:

```json
{ "data": { "id": "…", "name": "…", "url": "…", "is_active": true, "timeout_ms": 5000,
            "subscriptions": ["payment.succeeded"], "signing_secret": "whsec_…", "created_at": "…" } }
```

Rules:
- URL: parse with a real URL parser; scheme `https` (production); no userinfo; run SSRF validation (`security.md §2`) → `422 ENDPOINT_URL_REJECTED`.
- `timeout_ms` 1000–30000. Event types: `^[a-z0-9_]+(\.[a-z0-9_]+)*$`, ≤160 chars. Wildcards are out of scope for v1.
- Disabling an endpoint stops **new** deliveries; the worker also cancels still-pending deliveries for a disabled endpoint at attempt time.
- Secret rotation takes effect on the **next** attempt (v1: no overlap window; see `decisions.md`).

---

## 5. Events

| Method | Route | Auth | Purpose |
|---|---|---|---|
| POST | `/events` | API key | Ingest one event |
| GET | `/events` | Session | List (filters: `event_type`, `from`, `to`; cursor) |
| GET | `/events/:eventId` | Session | Event + payload + delivery summary (`:eventId` = `evt_…`) |

**Ingest request**

```http
POST /api/v1/events
Authorization: Bearer hr_live_xxxxxxxx
Idempotency-Key: order_456_payment_succeeded     # optional, ≤255 chars
Content-Type: application/json
```
```json
{ "event_type": "payment.succeeded", "data": { "payment_id": "payment_123", "amount": 25000, "currency": "INR" }, "source_id": "optional-customer-ref" }
```

Ingestion algorithm (all in `events.service.ts`, one transaction):

1. Resolve org from API key; atomically apply a Redis token bucket (`INGEST_RATE_LIMIT_PER_SEC`, fail-open if Redis is unavailable).
2. Validate body; `data` must be a JSON object; enforce `MAX_EVENT_BYTES` against canonical JSON bytes.
3. If `Idempotency-Key`: `request_hash = sha256(canonicalJson(body))`.
   `INSERT … ON CONFLICT DO NOTHING`. No row inserted ⇒ load existing: same hash ⇒ return original event (`202`); different hash ⇒ `409 IDEMPOTENCY_KEY_REUSED`. (A concurrent duplicate blocks on the unique index until the first tx commits, so no "in progress" state is needed.)
4. Insert event; find active endpoints with matching subscription; insert deliveries (`max_attempts = DEFAULT_MAX_ATTEMPTS`) and outbox rows; set `idempotency_keys.event_id`.
5. Commit → `202`.

`GET /events` and `GET /events/:eventId` require a session and organization membership. Lists use descending `(created_at, id)` keyset pagination and are always scoped to the active organization. Event and matching active endpoint deliveries plus `DELIVERY_REQUESTED` outbox rows are committed together; the API never publishes to RabbitMQ.

Zero matching endpoints is **not** an error: the event is stored, `202` returned, no deliveries created.

---

## 6. Deliveries & replay

| Method | Route | Purpose |
|---|---|---|
| GET | `/deliveries` | List (filters: `status`, `endpoint_id`, `event_id`, `from`, `to`) |
| GET | `/deliveries/:deliveryId` | Detail (`dlv_…`) |
| GET | `/deliveries/:deliveryId/attempts` | Attempt timeline (ascending `attempt_number`) |
| POST | `/deliveries/:deliveryId/replay` | Replay `FAILED` or `CANCELLED` delivery |
| POST | `/deliveries/:deliveryId/cancel` | Cancel `PENDING` or `RETRY_WAIT` delivery |

Delivery detail:

```json
{ "data": { "id": "dlv_…", "event_id": "evt_…", "endpoint_id": "…", "status": "RETRY_WAIT",
            "attempt_count": 3, "max_attempts": 8, "replay_count": 0,
            "next_attempt_at": "…", "last_attempt_at": "…", "created_at": "…" } }
```

Replay response `202` with the updated delivery. Replaying anything else ⇒ `409 STATE_CONFLICT`. Replay is audited (`delivery.replay`). Semantics in `delivery-engine.md §9`.

Attempt item: `attempt_number, started_at, finished_at, duration_ms, outcome, response_status_code, error_code, error_message, response_body_excerpt, request_url`. **Never** include request secrets/headers beyond the allowlist.

Delivery and attempt reads require a session and membership in the active organization. Lists use descending `(created_at, id)` keyset pagination; detail and attempt lookups scope through `organization_id`. Attempt timelines are ascending by `attempt_number`.

---

## 7. API keys

| Method | Route | Notes |
|---|---|---|
| POST | `/api-keys` | `{ name, expires_at? }` → returns full key **once**: `hr_live_<prefix>_<secret>` |
| GET | `/api-keys` | `id, name, key_prefix, last_used_at, expires_at, revoked_at, created_at` |
| DELETE | `/api-keys/:keyId` | Sets `revoked_at` (idempotent), audited |

Key format: `hr_live_` + 8-char lookup prefix + `_` + 32 random bytes base64url. Lookup by `key_prefix`, verify `HMAC-SHA256(API_KEY_PEPPER, fullKey)` with `timingSafeEqual`, reject if revoked/expired. Update `last_used_at` at most once per minute per key (avoid write amplification).

---

## 8. Analytics

Analytics routes require a session and active-organization membership. `from` and `to`
are ISO-8601 timestamps; omitted values default to the last 24 hours. All timestamps
in responses are ISO-8601 UTC.

| Method | Route | Query | Purpose |
|---|---|---|---|
| GET | `/analytics/overview` | `from?`, `to?` | Summary counts, success/latency metrics, and the 10 most recent failures |
| GET | `/analytics/timeseries` | `from?`, `to?`, `bucket=minute\|hour\|day`, `endpoint_id?` | Time buckets with event and delivery outcome counts |

### `GET /analytics/overview`

```json
{
  "data": {
    "from": "2026-12-21T00:00:00.000Z",
    "to": "2026-12-22T00:00:00.000Z",
    "events_received": 120,
    "deliveries": {
      "succeeded": 110,
      "failed": 4,
      "pending": 2,
      "processing": 1,
      "retry_wait": 2,
      "cancelled": 1
    },
    "success_rate": 0.9167,
    "avg_delivery_latency_ms": 842,
    "p95_delivery_latency_ms": 2140,
    "recent_failures": [
      {
        "delivery_id": "dlv_01J...",
        "event_id": "evt_01J...",
        "endpoint_id": "uuid",
        "attempt_number": 3,
        "response_status_code": 500,
        "error_code": "HTTP_500",
        "error_message": "Endpoint returned HTTP 500",
        "failed_at": "2026-12-21T23:58:10.000Z"
      }
    ]
  }
}
```

`success_rate` is succeeded deliveries divided by all terminal deliveries in the
window (`succeeded + failed`), or `null` when there are no terminal deliveries.
Latency metrics use completed HTTP attempts in the window and are `null` when no
completed attempts exist. `recent_failures` is capped at 10 and is ordered newest first.

### `GET /analytics/timeseries`

```json
{
  "data": {
    "from": "2026-12-21T00:00:00.000Z",
    "to": "2026-12-22T00:00:00.000Z",
    "bucket": "hour",
    "series": [
      {
        "bucket_start": "2026-12-21T23:00:00.000Z",
        "events_received": 12,
        "succeeded": 10,
        "failed": 1,
        "pending": 1,
        "processing": 0,
        "retry_wait": 0,
        "cancelled": 0
      }
    ]
  }
}
```

The range × bucket combination is capped at approximately 1,000 buckets and returns
`VALIDATION_ERROR` when it exceeds that limit. `endpoint_id`, when supplied, filters
delivery counts to that endpoint while event counts remain organization-wide.

Customer metrics here are different from platform metrics in Prometheus — don't mix them.

---

## 9. Rate limiting

- Ingestion: token bucket per organization (`INGEST_RATE_LIMIT_PER_SEC`, burst = 2×), Redis-backed. Over limit ⇒ `429 RATE_LIMITED` + `Retry-After`.
- Login/register: per IP and per email.
- Dashboard routes: generous per-user limit.
- Redis unavailable ⇒ ingestion **fails open** (log + metric); auth routes fail **closed**.

---

## 10. Outgoing webhook contract (what customers receive)

```http
POST <endpoint.url>
Content-Type: application/json
User-Agent: HookRelay/1.0
X-HookRelay-Event-ID: evt_01J…
X-HookRelay-Delivery-ID: dlv_01J…
X-HookRelay-Attempt: 3
X-HookRelay-Timestamp: 1797338400
X-HookRelay-Signature: v1=<hex hmac>
```

Body:

```json
{ "id": "evt_01J…", "type": "payment.succeeded", "created_at": "…", "data": { … } }
```

Success = any `2xx`. Everything else follows the retry table in `delivery-engine.md §5`. Redirects are **not** followed (a `3xx` is a permanent failure with a clear error message). Signature construction and a receiver verification example: `delivery-engine.md §6`.

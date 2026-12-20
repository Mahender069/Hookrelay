# Decisions & Spec Deviations

Where the original `SPEC.md` was ambiguous, internally inconsistent, or missing something needed to actually code it, the choice made is recorded here. **This file wins over `SPEC.md`.** Add a new row (or ADR section) whenever you decide something non-obvious.

## 1. Deviations / clarifications

| # | Spec says | We do | Why |
|---|---|---|---|
| D1 | Dashboard folders look like Next.js (`app/(auth)`), stack says "React" | **React + Vite SPA** with React Router + TanStack Query | No SSR need; simpler cookie auth against a separate API; matches the stack line. Keep the same page routes (`/app/...`) |
| D2 | Env has `JWT_ACCESS_SECRET`; auth section says "user session (HttpOnly cookie)" | **Opaque server-side sessions** (cookie = random token, DB stores its SHA-256, `sessions` table). No JWTs for dashboard auth | Revocable, no JWT pitfalls, simpler to reason about. Env var replaced by `SESSION_COOKIE_NAME`/`SESSION_TTL_DAYS` |
| D3 | Folder tree has `endpoint-safety.service.ts` only in the worker | URL/IP safety lives in **`packages/core`** (pure), used by API at registration and worker at delivery | The same rules must run in both processes; pure code is unit-testable |
| D4 | No place for shared domain logic | New package **`@hookrelay/core`** (ids, retry policy, state rules, signing, url/ip safety) | See D3; also keeps retry/signing logic testable without Docker |
| D5 | Lease/timeout mentioned, but `deliveries` has no lease columns | Added `locked_at`, `locked_by`, `lease_expires_at` + CHECK that they're set iff `PROCESSING` | Needed for the reaper; DB-enforced invariant |
| D6 | Replay: "decide whether to reset attempt counter" | **Never reset.** Attempt numbers stay monotonic; replay sets `max_attempts = attempt_count + DEFAULT_MAX_ATTEMPTS`, bumps `replay_count`, writes an audit row | `(delivery_id, attempt_number)` is unique and attempts are append-only; resetting would collide |
| D7 | Audit logs listed as "optional later" | `audit_logs` table is **v1** | Replay and key revocation "must be audited" per the spec's own requirement |
| D8 | Attempt row has non-null `outcome`, but outcome is unknown at attempt start | Attempt row is written **on completion**, in the same tx that updates the delivery. If a worker dies, the reaper writes a synthetic `LEASE_EXPIRED` attempt | Keeps history honest without half-written rows |
| D9 | Failed-message recovery covers outbox + retry only | Added **PENDING sweeper** | A message lost inside the broker (after outbox marked published) would otherwise strand a `PENDING` delivery forever |
| D10 | Queue message shows `delivery_id: "dlv_…"` (public id) | Message carries the **internal UUID** `deliveries.id` | PK lookup, no public-id parse; messages are internal |
| D11 | "Hash of secret key" for API keys | **HMAC-SHA256 with server pepper**, lookup by unique `key_prefix`, `timingSafeEqual` | Random 256-bit keys don't need a slow hash; pepper protects against DB-only leaks |
| D12 | SSRF requires blocking private IPs, but local dev needs a localhost receiver | `SSRF_ALLOW_PRIVATE` flag, **dev/test only**; process refuses to start with it on in production | Lets `tools/receiver-sim` work without weakening prod |
| D13 | Dashboard routes need an org; API routes in spec aren't org-scoped | Session routes take `X-Organization-Id`, verified against membership + role on every request | Users can belong to multiple orgs; keeps URLs as in the spec |
| D14 | Only `POST /events` described for ingestion auth | API keys are accepted **only** on `POST /events` in v1; everything else is session-only | Smallest credential surface for a long-lived secret |
| D15 | Retry defaults: base 5 s, 8 attempts | Keep as **dev profile** (fast demos) but document that the window is only ~10 min worst case; provide a production profile (base ≈30 s, 8–10 attempts) | Real receivers need a longer retry window |
| D16 | Disabling an endpoint "stops new deliveries" | Also: worker cancels still-`PENDING` deliveries of a disabled endpoint at attempt time | Avoids surprise deliveries to an endpoint the customer just turned off |
| D17 | JSONB payload + "sign the exact bytes" | Sign whatever string is sent on each attempt; accept that JSONB normalizes key order | Receiver verifies the bytes it receives, which is what matters |
| D18 | `SUCCEEDED` replay ("selected delivery") | v1 replays only `FAILED`/`CANCELLED` | Replaying successes risks duplicate side effects; add a forced replay later |
| D19 | Secret rotation "with controlled overlap" | v1: **immediate** rotation (next attempt uses new secret). Overlap via `endpoint_secret_versions` is a documented later improvement | Scope control |
| D20 | Redis outage behavior unspecified | Ingestion rate limiting **fails open**; auth rate limiting **fails closed** | Availability of ingestion vs protection of credentials |
| D21 | `X-Powered-By` etc. not mentioned | `helmet`, strict CORS allowlist, CSRF origin + custom-header check for cookie auth | Standard hardening for a cookie-authenticated SPA |

## 2. Non-goals reaffirmed

Exactly-once delivery, event streaming platform, transformation pipelines, multi-region active-active, billing, global ordering, wildcard subscriptions, invitation emails, per-endpoint retry policies (table only sketched), per-endpoint concurrency limits.

## 3. Open questions (resolve when you reach them, then move the answer to §1)

- Port allowlist for endpoint URLs (any port vs 443/80/8443 only)?
- Retention defaults for events (30 days proposed).
- Whether to expose a read-only API-key-authenticated `GET /events` for customers' own tooling.
- Per-endpoint concurrency cap to stop a slow receiver from hogging workers (likely v2).
- Whether to add `LISTEN/NOTIFY` to wake the publisher/scheduler instead of polling.

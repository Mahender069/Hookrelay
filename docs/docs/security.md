# Security

HookRelay makes outbound HTTP requests to URLs customers control, stores credentials, and serves many tenants from one database. Each of those is a classic way to get breached. Treat this file as a checklist, not background reading.

---

## 1. Threat model (short)

| Threat | Example | Mitigation | Verified by |
|---|---|---|---|
| **SSRF** | Customer registers `http://169.254.169.254/` to steal cloud credentials | URL + IP validation at registration **and** connect time, no redirects, pinned resolved IP, egress firewall in prod | `tests/integration/ssrf.test.ts`, unit tests for `ip-safety` |
| **DNS rebinding** | Hostname resolves public at registration, private at delivery | Resolve + validate inside the connect `lookup`; connect to that IP | Test with injected resolver returning private IP |
| **Cross-tenant access** | Guessing another org's `endpointId` | `organizationId` in every query; 404 not 403 for foreign IDs | `tests/integration/tenant-isolation.test.ts` |
| **Credential theft** | DB leak exposes API keys / signing secrets | API keys stored as HMAC hash; signing secrets AES-GCM encrypted; passwords Argon2id | Unit tests; code review checklist |
| **Log leakage** | Secrets or payloads end up in logs | Pino `redact`, never log bodies/headers wholesale | Test: logging an object with `authorization` yields `[Redacted]` |
| **Replay of forged webhooks** | Attacker posts to customer's receiver | HMAC signature + timestamp tolerance; documented receiver verification | Receiver example + unit tests |
| **Resource exhaustion** | Huge payloads, slow-loris destinations, retry storms | Size limits, timeouts, response caps, bounded retries/prefetch/batches, rate limits | Load tests |
| **CSRF on dashboard** | Malicious site triggers replay | SameSite=Lax cookie, Origin allowlist, custom header requirement | Integration test |
| **Brute force** | Password/API-key guessing | Rate limits per IP/email; high-entropy keys; same error for unknown user vs bad password | Integration test |

---

## 2. SSRF defence (`packages/core/src/url-safety.ts`, `ip-safety.ts`)

### URL rules (registration and delivery time)
- Parse with `new URL()`; reject on parse failure.
- Scheme must be `https` in production (`http` allowed only when `SSRF_ALLOW_PRIVATE=true`, i.e. local dev/test).
- Reject URLs with userinfo (`https://user:pass@host`), empty host, or a host that is a raw IP literal in a blocked range.
- Max URL length 2048. Optional port allowlist (default: any port except where it maps to an obviously internal service — decide and document).
- Normalize hostnames (lowercase, IDNA/punycode) before comparing.

### IP blocklist (IPv4 and IPv6) — check **every** resolved address

| Range | Why |
|---|---|
| `0.0.0.0/8`, `127.0.0.0/8` | "This network", loopback |
| `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` | RFC1918 private |
| `100.64.0.0/10` | Carrier-grade NAT |
| `169.254.0.0/16` | Link-local **incl. cloud metadata `169.254.169.254`** |
| `192.0.0.0/24`, `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` | Reserved / documentation |
| `198.18.0.0/15` | Benchmarking |
| `224.0.0.0/4`, `240.0.0.0/4`, `255.255.255.255/32` | Multicast, reserved, broadcast |
| `::/128`, `::1/128` | Unspecified, loopback |
| `fc00::/7` | Unique local (also covers `fd00:ec2::254` AWS IPv6 metadata) |
| `fe80::/10` | Link-local |
| `ff00::/8` | Multicast |
| `2001:db8::/32` | Documentation |
| `::ffff:0:0/96` (IPv4-mapped) | **Unwrap to the embedded IPv4 and check that instead** |
| `64:ff9b::/96`, `2002::/16` (NAT64 / 6to4) | Can embed IPv4 — unwrap or block |

Implementation: Node's `net.BlockList` (`addSubnet`) or a vetted library such as `ipaddr.js`. **Do not** write regexes for IPs.

Tests must include: decimal/octal/hex IP spellings (`2130706433`, `0177.0.0.1`, `0x7f.1`), `localhost`, `[::1]`, `::ffff:127.0.0.1`, a hostname resolving to both a public and a private address (must be blocked), and a redirect to a private IP (must not be followed).

### Defence in depth
Production worker network egress rules: deny to private ranges and metadata addresses at the network layer too. Document this in `operations.md`.

---

## 3. Secrets

### API keys
- Generate 32 random bytes (`crypto.randomBytes`), base64url. Format `hr_live_<8-char prefix>_<secret>`.
- Store `key_prefix` (indexed, unique) and `key_hash = HMAC-SHA256(API_KEY_PEPPER, fullKey)`. High-entropy random keys don't need a slow hash; the pepper protects against DB-only leaks.
- Verify with `timingSafeEqual`. Show the raw key once. Support expiry and revocation.

### Endpoint signing secrets
- Format `whsec_<base64url 32 bytes>`; show once at create/rotate.
- Encrypt at rest with **AES-256-GCM**: random 12-byte IV per secret, store `version.iv.tag.ciphertext` (base64) in `signing_secret_ciphertext`; `secret_key_version` records which master key encrypted it (enables key rotation).
- Master key from env/secret manager (`ENDPOINT_SECRET_ENCRYPTION_KEY`, 32 bytes base64). Never commit. In production use a KMS/managed secret store.
- Decrypt only in the worker immediately before signing. Never log, never return from any API after creation.

### Passwords & sessions
- Argon2id with library defaults at minimum (tune to ~100–250 ms on your hardware).
- Session cookie value: 32 random bytes; DB stores `sha256(cookie)`. `HttpOnly; Secure; SameSite=Lax; Path=/`. Sliding expiry (`SESSION_TTL_DAYS`). Logout deletes the row.
- Same error + similar timing for unknown email vs wrong password.

---

## 4. Tenant isolation rules

1. Org context comes from the API key or the verified `X-Organization-Id` + membership. **Never** from a request body.
2. Every Prisma query on a customer-owned model includes `organizationId` in `where`. No `findUnique({ where: { id } })` on tenant data. Use `findFirst({ where: { id, organizationId } })`.
3. Foreign IDs return `404 NOT_FOUND`, not `403`.
4. Service functions take `organizationId` as an explicit parameter — never fish it out of a global.
5. Integration test: create org A and org B; for **every** route that takes an ID, request A's resource with B's credentials; expect 404 and no side effects. Keep this test in CI permanently.

---

## 5. Input & output limits

| Item | Limit |
|---|---|
| Ingestion body | `MAX_EVENT_BYTES` (256 KiB default) |
| Other JSON bodies | 64 KiB |
| Event type | ≤160 chars, regex-restricted |
| Idempotency key | ≤255 chars |
| Endpoint URL | ≤2048 chars |
| Endpoint timeout | 1–30 s |
| Stored response excerpt | `RESPONSE_EXCERPT_MAX_BYTES` (2 KiB) |
| List page size | default 50, max 200 |
| Bulk replay | ≤100 per call |
| Outbox batch / scheduler batch / consumer prefetch | configurable, bounded |

---

## 6. Logging & redaction

- Pino `redact` paths: `req.headers.authorization`, `req.headers.cookie`, `*.password`, `*.passwordHash`, `*.signing_secret`, `*.signingSecretCiphertext`, `*.apiKey`, `*.keyHash`.
- Log IDs and counts, not payloads. If you must log a payload for debugging, log its size and event type only.
- Error responses never include stack traces, SQL, or internal hostnames.

---

## 7. HTTP hardening for the API

- `helmet` defaults, strict CORS allowlist (`DASHBOARD_ORIGIN`), JSON body size limits per route, `trust proxy` configured deliberately (rate limiting by IP depends on it).
- Request IDs on every request; consistent error handler; no `X-Powered-By`.
- Dependency hygiene: `pnpm audit` in CI; lockfile committed.

---

## 8. Review checklist (use on every PR that touches API, worker, or DB)

- [ ] Every query is tenant-scoped
- [ ] No secret, key, cookie, or full payload in logs or error messages
- [ ] New external input validated with Zod
- [ ] Any outbound HTTP goes through the safe client
- [ ] New limits/timeouts are bounded and configurable
- [ ] State changes are guarded `UPDATE … WHERE status = …`
- [ ] Failure path has a test
- [ ] Docs updated

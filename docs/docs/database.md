# Database

PostgreSQL is the source of truth. This file is the **implementation-ready** version of SPEC §6, with the gaps filled in (sessions, lease columns, audit log, idempotency + outbox models, constraints, raw locking SQL).

> Generator / datasource configuration changes between Prisma major versions. Follow the **current official Prisma setup docs** for those blocks; only the models and enums below are authoritative. Location: `packages/database/prisma/schema.prisma`.

---

## 1. Changes from the spec's schema sketch

| Addition | Why |
|---|---|
| `Session` model | Dashboard auth uses opaque server-side sessions (see `decisions.md`) |
| `Delivery.lockedAt / lockedBy / leaseExpiresAt` | Spec requires a processing lease but the table had no column for it |
| `Delivery.replayCount` | Replay bookkeeping |
| `AuditLog` model | Replay and security-sensitive actions must be audited from v1 |
| `IdempotencyKey`, `OutboxMessage` models | Spec listed tables but no Prisma models |
| `ON DELETE CASCADE` event→delivery→attempt | Needed for retention cleanup |
| CHECK constraints + extra partial indexes | Enforce invariants in the DB, not just in app code |

---

## 2. Prisma models

```prisma
enum OrganizationRole { OWNER ADMIN DEVELOPER VIEWER }

enum DeliveryStatus { PENDING PROCESSING RETRY_WAIT SUCCEEDED FAILED CANCELLED }

enum AttemptOutcome { SUCCEEDED RETRYABLE_FAILURE PERMANENT_FAILURE }

model User {
  id              String    @id @default(uuid()) @db.Uuid
  name            String    @db.VarChar(120)
  email           String    @unique @db.VarChar(255)   // store lowercased + trimmed
  passwordHash    String    @map("password_hash")      // Argon2id
  emailVerifiedAt DateTime? @map("email_verified_at") @db.Timestamptz
  createdAt       DateTime  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime  @updatedAt @map("updated_at") @db.Timestamptz

  memberships OrganizationMember[]
  sessions    Session[]

  @@map("users")
}

model Session {
  id         String   @id @default(uuid()) @db.Uuid
  userId     String   @map("user_id") @db.Uuid
  tokenHash  String   @unique @map("token_hash")       // sha256 of the cookie value
  expiresAt  DateTime @map("expires_at") @db.Timestamptz
  lastSeenAt DateTime @default(now()) @map("last_seen_at") @db.Timestamptz
  userAgent  String?  @map("user_agent") @db.VarChar(255)
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz
  user       User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@index([expiresAt])
  @@map("sessions")
}

model Organization {
  id        String   @id @default(uuid()) @db.Uuid
  name      String   @db.VarChar(160)
  slug      String   @unique @db.VarChar(80)
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz

  members   OrganizationMember[]
  apiKeys   ApiKey[]
  endpoints Endpoint[]
  events    Event[]
  auditLogs AuditLog[]

  @@map("organizations")
}

model OrganizationMember {
  id             String           @id @default(uuid()) @db.Uuid
  organizationId String           @map("organization_id") @db.Uuid
  userId         String           @map("user_id") @db.Uuid
  role           OrganizationRole
  createdAt      DateTime         @default(now()) @map("created_at") @db.Timestamptz
  organization   Organization     @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  user           User             @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([organizationId, userId])
  @@index([userId])
  @@map("organization_members")
}

model ApiKey {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @map("organization_id") @db.Uuid
  name           String       @db.VarChar(120)
  keyPrefix      String       @unique @map("key_prefix") @db.VarChar(24)  // e.g. "hr_live_ab12cd34"
  keyHash        String       @map("key_hash")                            // HMAC-SHA256(pepper, fullKey)
  lastUsedAt     DateTime?    @map("last_used_at") @db.Timestamptz
  expiresAt      DateTime?    @map("expires_at") @db.Timestamptz
  revokedAt      DateTime?    @map("revoked_at") @db.Timestamptz
  createdAt      DateTime     @default(now()) @map("created_at") @db.Timestamptz
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@index([organizationId])
  @@map("api_keys")
}

model Endpoint {
  id                      String       @id @default(uuid()) @db.Uuid
  organizationId          String       @map("organization_id") @db.Uuid
  name                    String       @db.VarChar(120)
  url                     String
  signingSecretCiphertext String       @map("signing_secret_ciphertext")
  secretKeyVersion        String       @map("secret_key_version") @db.VarChar(40)
  isActive                Boolean      @default(true) @map("is_active")
  timeoutMs               Int          @default(5000) @map("timeout_ms")
  createdAt               DateTime     @default(now()) @map("created_at") @db.Timestamptz
  updatedAt               DateTime     @updatedAt @map("updated_at") @db.Timestamptz
  disabledAt              DateTime?    @map("disabled_at") @db.Timestamptz

  organization  Organization           @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  subscriptions EndpointSubscription[]
  deliveries    Delivery[]

  @@index([organizationId, isActive])
  @@map("endpoints")
}
// Endpoints are SOFT-deleted (isActive=false, disabledAt set). Never hard-delete: deliveries reference them.

model EndpointSubscription {
  id         String   @id @default(uuid()) @db.Uuid
  endpointId String   @map("endpoint_id") @db.Uuid
  eventType  String   @map("event_type") @db.VarChar(160)
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz
  endpoint   Endpoint @relation(fields: [endpointId], references: [id], onDelete: Cascade)

  @@unique([endpointId, eventType])
  @@index([eventType])
  @@map("endpoint_subscriptions")
}

model Event {
  id             String       @id @default(uuid()) @db.Uuid
  publicId       String       @unique @map("public_id") @db.VarChar(40)   // evt_<ulid>
  organizationId String       @map("organization_id") @db.Uuid
  eventType      String       @map("event_type") @db.VarChar(160)
  payload        Json                                                    // immutable after insert
  sourceId       String?      @map("source_id") @db.VarChar(160)
  createdAt      DateTime     @default(now()) @map("created_at") @db.Timestamptz
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  deliveries     Delivery[]

  @@index([organizationId, createdAt(sort: Desc)])
  @@index([organizationId, eventType, createdAt(sort: Desc)])
  @@map("events")
}

model Delivery {
  id             String         @id @default(uuid()) @db.Uuid
  publicId       String         @unique @map("public_id") @db.VarChar(40)  // dlv_<ulid>
  organizationId String         @map("organization_id") @db.Uuid
  eventId        String         @map("event_id") @db.Uuid
  endpointId     String         @map("endpoint_id") @db.Uuid
  status         DeliveryStatus @default(PENDING)
  attemptCount   Int            @default(0) @map("attempt_count")
  maxAttempts    Int            @default(8) @map("max_attempts")
  replayCount    Int            @default(0) @map("replay_count")
  nextAttemptAt  DateTime?      @map("next_attempt_at") @db.Timestamptz
  lastAttemptAt  DateTime?      @map("last_attempt_at") @db.Timestamptz
  lockedAt       DateTime?      @map("locked_at") @db.Timestamptz
  lockedBy       String?        @map("locked_by") @db.VarChar(80)          // worker id
  leaseExpiresAt DateTime?      @map("lease_expires_at") @db.Timestamptz
  succeededAt    DateTime?      @map("succeeded_at") @db.Timestamptz
  failedAt       DateTime?      @map("failed_at") @db.Timestamptz
  createdAt      DateTime       @default(now()) @map("created_at") @db.Timestamptz
  updatedAt      DateTime       @updatedAt @map("updated_at") @db.Timestamptz

  event    Event             @relation(fields: [eventId], references: [id], onDelete: Cascade)
  endpoint Endpoint          @relation(fields: [endpointId], references: [id])
  attempts DeliveryAttempt[]

  @@unique([eventId, endpointId])
  @@index([organizationId, status, createdAt(sort: Desc)])
  @@index([endpointId, createdAt(sort: Desc)])
  @@map("deliveries")
}

model DeliveryAttempt {
  id                  String         @id @default(uuid()) @db.Uuid
  deliveryId          String         @map("delivery_id") @db.Uuid
  attemptNumber       Int            @map("attempt_number")
  requestUrl          String         @map("request_url")
  requestHeaders      Json           @map("request_headers")        // redacted allowlist only
  responseStatusCode  Int?           @map("response_status_code")
  responseHeaders     Json?          @map("response_headers")       // allowlisted only
  responseBodyExcerpt String?        @map("response_body_excerpt")  // <= RESPONSE_EXCERPT_MAX_BYTES
  errorCode           String?        @map("error_code") @db.VarChar(80)
  errorMessage        String?        @map("error_message")
  durationMs          Int?           @map("duration_ms")
  outcome             AttemptOutcome
  startedAt           DateTime       @map("started_at") @db.Timestamptz
  finishedAt          DateTime?      @map("finished_at") @db.Timestamptz
  delivery            Delivery       @relation(fields: [deliveryId], references: [id], onDelete: Cascade)

  @@unique([deliveryId, attemptNumber])
  @@map("delivery_attempts")
}

model IdempotencyKey {
  id             String   @id @default(uuid()) @db.Uuid
  organizationId String   @map("organization_id") @db.Uuid
  key            String   @db.VarChar(255)
  requestHash    String   @map("request_hash") @db.VarChar(64)   // sha256 hex of canonical body
  eventId        String?  @map("event_id") @db.Uuid
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz
  expiresAt      DateTime @map("expires_at") @db.Timestamptz

  @@unique([organizationId, key])
  @@index([expiresAt])
  @@map("idempotency_keys")
}

model OutboxMessage {
  id              String    @id @default(uuid()) @db.Uuid
  organizationId  String    @map("organization_id") @db.Uuid
  aggregateType   String    @map("aggregate_type") @db.VarChar(40)    // 'DELIVERY'
  aggregateId     String    @map("aggregate_id") @db.Uuid             // delivery.id
  messageType     String    @map("message_type") @db.VarChar(80)      // 'DELIVERY_REQUESTED'
  payload         Json
  publishedAt     DateTime? @map("published_at") @db.Timestamptz
  availableAt     DateTime  @default(now()) @map("available_at") @db.Timestamptz
  lockedAt        DateTime? @map("locked_at") @db.Timestamptz
  lockToken       String?   @map("lock_token") @db.Uuid
  publishAttempts Int       @default(0) @map("publish_attempts")
  lastError       String?   @map("last_error")
  createdAt       DateTime  @default(now()) @map("created_at") @db.Timestamptz

  @@map("outbox_messages")
}

model AuditLog {
  id             String       @id @default(uuid()) @db.Uuid
  organizationId String       @map("organization_id") @db.Uuid
  actorUserId    String?      @map("actor_user_id") @db.Uuid
  actorApiKeyId  String?      @map("actor_api_key_id") @db.Uuid
  action         String       @db.VarChar(80)      // 'delivery.replay', 'api_key.revoke', 'endpoint.rotate_secret' ...
  targetType     String       @map("target_type") @db.VarChar(40)
  targetId       String       @map("target_id") @db.VarChar(80)
  metadata       Json?
  createdAt      DateTime     @default(now()) @map("created_at") @db.Timestamptz
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)

  @@index([organizationId, createdAt(sort: Desc)])
  @@map("audit_logs")
}
```

---

## 3. Raw SQL migration extras

Prisma can't express these. Add them in a hand-edited migration (`prisma migrate dev --create-only`, then edit the SQL).

```sql
-- Partial indexes that back the background loops
CREATE INDEX idx_outbox_unpublished
  ON outbox_messages (available_at, created_at)
  WHERE published_at IS NULL;

CREATE INDEX idx_deliveries_due
  ON deliveries (next_attempt_at)
  WHERE status = 'RETRY_WAIT';

CREATE INDEX idx_deliveries_lease
  ON deliveries (lease_expires_at)
  WHERE status = 'PROCESSING';

CREATE INDEX idx_deliveries_pending_age
  ON deliveries (updated_at)
  WHERE status = 'PENDING';

-- Invariants enforced by the database
ALTER TABLE endpoints
  ADD CONSTRAINT chk_endpoint_timeout CHECK (timeout_ms BETWEEN 1000 AND 30000);

ALTER TABLE deliveries
  ADD CONSTRAINT chk_attempts_range
    CHECK (attempt_count >= 0 AND max_attempts BETWEEN 1 AND 100 AND attempt_count <= max_attempts),
  ADD CONSTRAINT chk_lease_consistency
    CHECK ((status = 'PROCESSING') = (lease_expires_at IS NOT NULL AND locked_by IS NOT NULL));

ALTER TABLE delivery_attempts
  ADD CONSTRAINT chk_attempt_number CHECK (attempt_number >= 1);
```

> Optional hardening: composite FKs (`(event_id, organization_id)` → `events (id, organization_id)`) so a delivery can never point at another tenant's event or endpoint. Worth doing in Phase 7 once the basics work.

---

## 4. Locking queries (use `prisma.$queryRaw` / `$executeRaw` with parameters — never string-concatenate)

These are the contracts the background loops rely on. Exact orchestration is in `delivery-engine.md`.

### 4.1 Outbox: claim a batch

```sql
WITH claimed AS (
  SELECT id FROM outbox_messages
  WHERE published_at IS NULL
    AND available_at <= now()
    AND (locked_at IS NULL OR locked_at < now() - make_interval(secs => $1))   -- $1 = claim TTL secs (recover crashed publishers)
  ORDER BY available_at, created_at
  LIMIT $2
  FOR UPDATE SKIP LOCKED
)
UPDATE outbox_messages o
SET locked_at = now(), lock_token = $3, publish_attempts = o.publish_attempts + 1
FROM claimed
WHERE o.id = claimed.id
RETURNING o.*;
```

Mark published (only if we still own the claim):

```sql
UPDATE outbox_messages
SET published_at = now(), locked_at = NULL, lock_token = NULL
WHERE id = ANY($1) AND lock_token = $2;
```

Release on publish failure (with backoff):

```sql
UPDATE outbox_messages
SET locked_at = NULL, lock_token = NULL, last_error = $3,
    available_at = now() + make_interval(secs => $4)
WHERE id = ANY($1) AND lock_token = $2;
```

### 4.2 Delivery: claim for an attempt (consumer)

```sql
UPDATE deliveries
SET status = 'PROCESSING',
    attempt_count = attempt_count + 1,
    locked_at = now(),
    locked_by = $2,
    lease_expires_at = now() + make_interval(secs => $3),   -- timeout_ms/1000 + slack
    next_attempt_at = NULL,
    updated_at = now()
WHERE id = $1 AND status = 'PENDING'
RETURNING *;
```

0 rows ⇒ duplicate message, already terminal, or owned by another worker ⇒ **ack and stop**.

### 4.3 Delivery: complete an attempt (consumer, same tx as the attempt insert)

```sql
-- inside one transaction:
INSERT INTO delivery_attempts (...) VALUES (...);

UPDATE deliveries
SET status = $3,                 -- SUCCEEDED | RETRY_WAIT | FAILED
    next_attempt_at = $4,        -- only for RETRY_WAIT
    last_attempt_at = now(),
    succeeded_at = CASE WHEN $3 = 'SUCCEEDED' THEN now() ELSE succeeded_at END,
    failed_at    = CASE WHEN $3 = 'FAILED'    THEN now() ELSE failed_at END,
    locked_at = NULL, locked_by = NULL, lease_expires_at = NULL,
    updated_at = now()
WHERE id = $1 AND status = 'PROCESSING' AND locked_by = $2;
-- 0 rows ⇒ lease was lost ⇒ ROLLBACK the whole tx, log LEASE_LOST.
```

### 4.4 Scheduler: due retries → PENDING (+ outbox in same tx)

```sql
WITH due AS (
  SELECT id FROM deliveries
  WHERE status = 'RETRY_WAIT' AND next_attempt_at <= now()
  ORDER BY next_attempt_at
  LIMIT $1
  FOR UPDATE SKIP LOCKED
)
UPDATE deliveries d
SET status = 'PENDING', next_attempt_at = NULL, updated_at = now()
FROM due WHERE d.id = due.id
RETURNING d.id, d.organization_id;
-- then INSERT one outbox_messages row per returned id, same transaction.
```

### 4.5 Reaper: expired leases

```sql
SELECT id, attempt_count, max_attempts, endpoint_id
FROM deliveries
WHERE status = 'PROCESSING' AND lease_expires_at < now()
ORDER BY lease_expires_at
LIMIT $1
FOR UPDATE SKIP LOCKED;
-- For each row, in the same tx:
--   INSERT synthetic attempt (attempt_number = attempt_count, outcome RETRYABLE_FAILURE, error_code 'LEASE_EXPIRED')
--   UPDATE status -> RETRY_WAIT (with backoff) or FAILED if attempt_count >= max_attempts; clear lease columns.
```

### 4.6 Sweeper: stuck PENDING

```sql
SELECT d.id, d.organization_id
FROM deliveries d
WHERE d.status = 'PENDING'
  AND d.updated_at < now() - make_interval(secs => $1)       -- e.g. 300
  AND NOT EXISTS (
    SELECT 1 FROM outbox_messages o
    WHERE o.aggregate_id = d.id AND o.published_at IS NULL
  )
ORDER BY d.updated_at
LIMIT $2
FOR UPDATE OF d SKIP LOCKED;
-- Insert a fresh outbox row for each and touch updated_at (so it isn't re-swept immediately).
```

### 4.7 Keyset pagination (events / deliveries)

Order by `(created_at DESC, id DESC)`. Cursor = base64url(JSON `{c: createdAtISO, i: id}`).

```sql
... WHERE organization_id = $org
      AND (created_at, id) < ($cursorCreatedAt, $cursorId)
ORDER BY created_at DESC, id DESC
LIMIT $limit + 1;   -- fetch one extra row to compute has_more
```

---

## 5. Retention & cleanup (Phase 7)

| Data | Default retention | Notes |
|---|---|---|
| `events` (+ cascaded deliveries/attempts) | 30 days (configurable) | Delete in small batches (`LIMIT 1000` loop) to avoid long locks |
| `outbox_messages` where `published_at` set | 3 days | Keep briefly for debugging |
| `idempotency_keys` | Until `expires_at` (24h default) | |
| `sessions` | Until `expires_at` | |
| `audit_logs` | 1 year | |

---

## 6. Seed data (`packages/database/prisma/seed.ts`)

One user, one org (OWNER), one API key (print the raw key once to the console), two endpoints (`http://localhost:5050/ok` and `/flaky` from `tools/receiver-sim`) subscribed to `payment.succeeded`. Seeding endpoints with localhost URLs requires `SSRF_ALLOW_PRIVATE=true` (dev only).

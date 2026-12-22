import { z } from 'zod';

const booleanStringSchema = z
  .enum(['true', 'false'])
  .default('false')
  .transform((val) => val === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    // API
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(0),
    DASHBOARD_ORIGIN: z.string().url().default('http://localhost:3000'),
    SESSION_COOKIE_NAME: z.string().min(1).default('hr_session'),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(7),

    // Infra
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    DATABASE_URL_TEST: z.string().min(1).optional(),
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
    RABBITMQ_URL: z.string().min(1, 'RABBITMQ_URL is required'),

    // Secrets
    API_KEY_PEPPER: z.string().min(16, 'API_KEY_PEPPER must be at least 16 characters'),
    ENDPOINT_SECRET_ENCRYPTION_KEY: z
      .string()
      .min(1, 'ENDPOINT_SECRET_ENCRYPTION_KEY is required'),
    ENDPOINT_SECRET_KEY_VERSION: z.string().min(1).default('v1'),

    // Limits
    MAX_EVENT_BYTES: z.coerce.number().int().positive().default(262144),
    INGEST_RATE_LIMIT_PER_SEC: z.coerce.number().int().positive().default(100),
    IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().positive().default(24),
    RESPONSE_EXCERPT_MAX_BYTES: z.coerce.number().int().positive().default(2048),

    // Delivery & retry
    DEFAULT_ENDPOINT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(5000),
    MAX_ENDPOINT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(30000),
    DEFAULT_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(8),
    RETRY_BASE_DELAY_MS: z.coerce.number().int().positive().default(5000),
    RETRY_MAX_DELAY_MS: z.coerce.number().int().positive().default(3600000),
    DELIVERY_LEASE_SLACK_MS: z.coerce.number().int().positive().default(30000),

    // Worker loops
    WORKER_PREFETCH: z.coerce.number().int().positive().default(10),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().positive().default(50),
    OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(500),
    OUTBOX_CLAIM_TTL_MS: z.coerce.number().int().positive().default(30000),
    SCHEDULER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
    SCHEDULER_BATCH_SIZE: z.coerce.number().int().positive().default(100),
    PENDING_SWEEP_AFTER_SECS: z.coerce.number().int().positive().default(300),
    CLEANUP_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
    CLEANUP_BATCH_SIZE: z.coerce.number().int().positive().max(10_000).default(1_000),
    EVENT_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
    OUTBOX_RETENTION_DAYS: z.coerce.number().int().positive().default(3),
    AUDIT_LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(365),

    // SSRF
    SSRF_ALLOW_PRIVATE: booleanStringSchema,
  })
  .superRefine((val, ctx) => {
    if (val.NODE_ENV === 'production' && val.SSRF_ALLOW_PRIVATE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SSRF_ALLOW_PRIVATE'],
        message: 'SSRF_ALLOW_PRIVATE cannot be true when NODE_ENV is production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Parses and validates an environment variable map, throwing a single error
 * that lists every invalid or missing variable.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}

let cachedEnv: Env | undefined;

/**
 * Loads and caches environment configuration from process.env.
 */
export function loadEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

import { createServer, type Server } from 'node:http';
import type { Request, RequestHandler, Response } from 'express';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from 'prom-client';

export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry, prefix: 'hookrelay_' });

export const appMetrics = {
  eventsIngested: new Counter({
    name: 'hookrelay_events_ingested_total',
    help: 'Event ingestion outcomes.',
    labelNames: ['result'],
    registers: [metricsRegistry],
  }),
  deliveries: new Counter({
    name: 'hookrelay_deliveries_total',
    help: 'Terminal delivery outcomes.',
    labelNames: ['status'],
    registers: [metricsRegistry],
  }),
  deliveryAttempts: new Counter({
    name: 'hookrelay_delivery_attempts_total',
    help: 'Outbound delivery attempts.',
    labelNames: ['outcome', 'error_code'],
    registers: [metricsRegistry],
  }),
  deliveryDuration: new Histogram({
    name: 'hookrelay_delivery_duration_seconds',
    help: 'Outbound delivery duration in seconds.',
    labelNames: ['outcome'],
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
    registers: [metricsRegistry],
  }),
  httpRequestDuration: new Histogram({
    name: 'hookrelay_http_request_duration_seconds',
    help: 'API request duration in seconds.',
    labelNames: ['route', 'method', 'status_class'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
    registers: [metricsRegistry],
  }),
  queueMessages: new Gauge({
    name: 'hookrelay_queue_messages',
    help: 'Messages currently visible in a RabbitMQ queue.',
    labelNames: ['queue'],
    registers: [metricsRegistry],
  }),
  outboxPending: new Gauge({
    name: 'hookrelay_outbox_pending',
    help: 'Unpublished outbox rows.',
    registers: [metricsRegistry],
  }),
  outboxOldestAge: new Gauge({
    name: 'hookrelay_outbox_oldest_age_seconds',
    help: 'Age of the oldest unpublished outbox row.',
    registers: [metricsRegistry],
  }),
  retryDue: new Gauge({
    name: 'hookrelay_retry_due',
    help: 'Retry-wait deliveries already due.',
    registers: [metricsRegistry],
  }),
  processingStuck: new Gauge({
    name: 'hookrelay_processing_stuck',
    help: 'Processing deliveries past their lease expiry.',
    registers: [metricsRegistry],
  }),
  pendingStale: new Gauge({
    name: 'hookrelay_pending_stale',
    help: 'Pending deliveries older than the sweep threshold.',
    registers: [metricsRegistry],
  }),
  workerInflight: new Gauge({
    name: 'hookrelay_worker_inflight',
    help: 'Attempts currently in flight in a consumer process.',
    registers: [metricsRegistry],
  }),
  leaseLost: new Counter({
    name: 'hookrelay_lease_lost_total',
    help: 'Attempt completions rejected because the worker lease was lost.',
    registers: [metricsRegistry],
  }),
  redisFailopen: new Counter({
    name: 'hookrelay_redis_failopen_total',
    help: 'Ingestion rate-limit checks skipped because Redis was unavailable.',
    registers: [metricsRegistry],
  }),
};

export type Metrics = typeof appMetrics;

function routeTemplate(req: Request): string {
  const route = req.route?.path;
  if (typeof route === 'string') return `${req.baseUrl}${route}`;
  return 'unmatched';
}

function statusClass(statusCode: number): string {
  return `${Math.floor(statusCode / 100)}xx`;
}

/** Records RED metrics without putting tenant or resource identifiers in labels. */
export function createMetricsMiddleware(metrics: Metrics = appMetrics): RequestHandler {
  return (req, res, next) => {
    const started = process.hrtime.bigint();
    res.once('finish', () => {
      const elapsedSeconds = Number(process.hrtime.bigint() - started) / 1_000_000_000;
      metrics.httpRequestDuration.observe(
        {
          route: routeTemplate(req),
          method: req.method,
          status_class: statusClass(res.statusCode),
        },
        elapsedSeconds,
      );
    });
    next();
  };
}

export async function metricsHandler(_req: Request, res: Response): Promise<void> {
  res.setHeader('Content-Type', metricsRegistry.contentType);
  res.end(await metricsRegistry.metrics());
}

/** Worker processes do not own Express, so they expose the same registry on a tiny HTTP server. */
export function startMetricsServer(port: number): Server | undefined {
  if (port <= 0) return undefined;
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    void metricsRegistry
      .metrics()
      .then((body) => {
        res.setHeader('Content-Type', metricsRegistry.contentType);
        res.end(body);
      })
      .catch(() => {
        res.statusCode = 500;
        res.end('Metrics unavailable');
      });
  });
  server.listen(port, '0.0.0.0');
  return server;
}

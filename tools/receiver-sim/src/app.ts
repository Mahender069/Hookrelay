import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { type Express, type Request } from 'express';

export interface ReceivedRequest {
  event_id: string | null;
  delivery_id: string | null;
  attempt: number | null;
  signature_valid: boolean;
  body: string;
  received_at: string;
}

export interface ReceiverSimClock {
  now(): Date;
}

export function createReceiverSim(
  secret: string,
  options: { clock?: ReceiverSimClock } = {},
): { app: Express; received: ReceivedRequest[] } {
  const app = express();
  const received: ReceivedRequest[] = [];
  const counts = new Map<string, number>();
  const clock = options.clock ?? { now: () => new Date() };
  app.disable('x-powered-by');
  app.use(express.raw({ type: 'application/json', limit: '256kb' }));

  const record = (req: Request): ReceivedRequest => {
    const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const timestamp = Number(req.header('X-HookRelay-Timestamp'));
    const signature = req.header('X-HookRelay-Signature') ?? '';
    const expected = `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
    const givenBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);
    const signatureValid =
      Number.isFinite(timestamp) &&
      Math.abs(clock.now().getTime() / 1000 - timestamp) <= 300 &&
      givenBuffer.length === expectedBuffer.length &&
      timingSafeEqual(givenBuffer, expectedBuffer);
    let parsed: { id?: string } = {};
    try {
      parsed = JSON.parse(body) as { id?: string };
    } catch {
      // The simulator still records malformed requests for inspection.
    }
    const item = {
      event_id: req.header('X-HookRelay-Event-ID') ?? parsed.id ?? null,
      delivery_id: req.header('X-HookRelay-Delivery-ID') ?? null,
      attempt: Number(req.header('X-HookRelay-Attempt')) || null,
      signature_valid: signatureValid,
      body,
      received_at: clock.now().toISOString(),
    };
    received.push(item);
    const countKey = item.delivery_id ?? item.event_id ?? 'unknown';
    counts.set(countKey, (counts.get(countKey) ?? 0) + 1);
    return item;
  };

  app.post('/ok', (req, res) => {
    record(req);
    res.status(200).json({ ok: true });
  });
  app.post('/flaky', (req, res) => {
    const item = record(req);
    const failFirst = Number(req.query.failFirst ?? 1);
    const count = counts.get(item.delivery_id ?? item.event_id ?? 'unknown') ?? 1;
    if (count <= failFirst) res.status(500).json({ error: 'temporary failure' });
    else res.status(200).json({ ok: true });
  });
  app.post('/slow', async (req, res) => {
    record(req);
    const ms = Math.min(60_000, Math.max(0, Number(req.query.ms ?? 1000)));
    await new Promise((resolve) => setTimeout(resolve, ms));
    if (!res.headersSent) res.status(200).json({ ok: true });
  });
  app.post('/status/:code', (req, res) => {
    record(req);
    const status = Number(req.params.code);
    const retryAfter = req.query.retryAfter;
    if (typeof retryAfter === 'string') res.setHeader('Retry-After', retryAfter);
    res.status(status).json({ status });
  });
  app.post('/redirect', (req, res) => {
    record(req);
    res.redirect(302, String(req.query.to ?? '/ok'));
  });
  app.post('/drop', (req, _res) => {
    record(req);
    req.socket.destroy();
  });
  app.get('/received', (_req, res) => res.json({ data: received }));
  app.delete('/received', (_req, res) => {
    received.length = 0;
    counts.clear();
    res.sendStatus(204);
  });

  return { app, received };
}

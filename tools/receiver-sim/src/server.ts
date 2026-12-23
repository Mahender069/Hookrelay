import { createReceiverSim } from './app.js';

const secret =
  process.env.RECEIVER_SIM_SECRET ??
  (process.env.NODE_ENV === 'development' ? 'whsec_local-test' : undefined);
if (!secret) throw new Error('RECEIVER_SIM_SECRET is required outside development');
const port = Number(process.env.RECEIVER_SIM_PORT ?? 4100);
const { app } = createReceiverSim(secret);
const server = app.listen(port, '0.0.0.0', () => {
  process.stdout.write(`receiver-sim listening on ${port}\n`);
});

function shutdown(): void {
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

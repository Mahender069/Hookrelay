import pino, { type Logger as PinoLogger } from 'pino';

export type Logger = PinoLogger;

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.apiKey',
  '*.signingSecret',
  '*.token',
  '*.secret',
];

export interface CreateLoggerOptions {
  level: string;
  name?: string;
}

/**
 * Creates a structured Pino logger with secret redaction enabled.
 */
export function createLogger(options: CreateLoggerOptions): Logger {
  return pino({
    name: options.name ?? 'hookrelay',
    level: options.level,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

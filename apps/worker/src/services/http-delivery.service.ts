import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, request } from 'undici';
import {
  isBlockedIp,
  systemClock,
  validateEndpointUrl,
  type Clock,
  type DnsResolver,
} from '@hookrelay/core';

const RESPONSE_HEADER_ALLOWLIST = new Set([
  'content-type',
  'content-length',
  'retry-after',
  'date',
  'server',
  'x-request-id',
]);

export interface HttpAttemptResult {
  statusCode: number | null;
  responseHeaders: Record<string, string>;
  responseBodyExcerpt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number;
  outcome: 'SUCCEEDED' | 'RETRYABLE_FAILURE' | 'PERMANENT_FAILURE';
  requestUrl: string;
}

export interface HttpDeliveryOptions {
  url: string;
  timeoutMs: number;
  body: string;
  headers: Record<string, string>;
  allowPrivate: boolean;
  responseExcerptMaxBytes: number;
  resolveDns?: DnsResolver;
  clock?: Clock;
}

function headerMap(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const normalized = name.toLowerCase();
    if (RESPONSE_HEADER_ALLOWLIST.has(normalized) && value !== undefined) {
      result[normalized] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  return result;
}

function safeError(error: unknown): {
  code: string;
  message: string;
  outcome: HttpAttemptResult['outcome'];
} {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const name = error instanceof Error ? error.name : '';
  if (code === 'ENDPOINT_URL_REJECTED' || code === 'BLOCKED_DESTINATION') {
    return {
      code: 'BLOCKED_DESTINATION',
      message: 'Destination address is not allowed',
      outcome: 'PERMANENT_FAILURE',
    };
  }
  if (
    /TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_CONNECT_TIMEOUT|AbortError/i.test(
      `${code} ${name}`,
    )
  ) {
    return { code: 'TIMEOUT', message: 'Endpoint request timed out', outcome: 'RETRYABLE_FAILURE' };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return {
      code: code === 'ENOTFOUND' ? 'DNS_NOT_FOUND' : 'DNS_TEMP',
      message: 'Endpoint hostname could not be resolved',
      outcome: 'RETRYABLE_FAILURE',
    };
  }
  if (code === 'ECONNREFUSED') {
    return {
      code: 'CONNECTION_REFUSED',
      message: 'Endpoint refused the connection',
      outcome: 'RETRYABLE_FAILURE',
    };
  }
  if (code === 'ECONNRESET') {
    return {
      code: 'CONNECTION_RESET',
      message: 'Endpoint reset the connection',
      outcome: 'RETRYABLE_FAILURE',
    };
  }
  if (/CERT_|TLS|ERR_TLS/i.test(code)) {
    return { code: 'TLS_ERROR', message: 'TLS validation failed', outcome: 'PERMANENT_FAILURE' };
  }
  return {
    code: 'CONNECTION_ERROR',
    message: 'Could not connect to endpoint',
    outcome: 'RETRYABLE_FAILURE',
  };
}

function classifyStatus(statusCode: number): HttpAttemptResult['outcome'] {
  if (statusCode >= 200 && statusCode < 300) return 'SUCCEEDED';
  if (statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode >= 500) {
    return 'RETRYABLE_FAILURE';
  }
  return 'PERMANENT_FAILURE';
}

async function readExcerpt(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<string | null> {
  const chunks: Buffer[] = [];
  let count = 0;
  for await (const value of body) {
    const chunk = Buffer.from(value);
    const remaining = maxBytes - count;
    if (remaining <= 0) break;
    chunks.push(chunk.subarray(0, remaining));
    count += Math.min(chunk.length, remaining);
    if (chunk.length > remaining) break;
  }
  if (count === 0) return null;
  return Array.from(Buffer.concat(chunks).toString('utf8'))
    .filter((character) => {
      const code = character.codePointAt(0)!;
      return !(code <= 0x08 || (code >= 0x0b && code <= 0x1f) || (code >= 0x7f && code <= 0x9f));
    })
    .join('');
}

export async function sendWebhook(options: HttpDeliveryOptions): Promise<HttpAttemptResult> {
  const clock = options.clock ?? systemClock;
  const startedAt = clock.now();
  let safeUrl = '[invalid-url]';
  let agent: Agent | undefined;
  try {
    try {
      const candidate = new URL(options.url);
      safeUrl = `${candidate.origin}${candidate.pathname}`;
    } catch {
      // Keep malformed customer URLs out of persistent attempt details.
    }
    const resolveDns =
      options.resolveDns ??
      (async (hostname: string) => {
        const records = await lookup(hostname, { all: true });
        return records.map((record) => record.address);
      });
    const validation = await validateEndpointUrl(options.url, {
      allowPrivate: options.allowPrivate,
      resolveDns,
    });
    if (!validation.ok) {
      const error = Object.assign(new Error('blocked'), { code: 'BLOCKED_DESTINATION' });
      throw error;
    }
    const parsedUrl = new URL(validation.normalizedUrl);
    safeUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;

    // Re-resolve and check every address in the actual socket lookup to close the DNS-rebinding gap.
    const secureLookup = (
      hostname: string,
      lookupOptions: { all?: boolean },
      callback: (
        error: NodeJS.ErrnoException | null,
        address: string | { address: string; family: number }[],
        family?: number,
      ) => void,
    ): void => {
      void resolveDns(hostname)
        .then((addresses) => {
          if (addresses.length === 0 || (!options.allowPrivate && addresses.some(isBlockedIp))) {
            callback(Object.assign(new Error('blocked'), { code: 'BLOCKED_DESTINATION' }), '');
            return;
          }
          const records = addresses.map((address) => ({ address, family: isIP(address) }));
          if (lookupOptions.all) callback(null, records);
          else callback(null, records[0]!.address, records[0]!.family);
        })
        .catch((error: unknown) => {
          const dnsError: NodeJS.ErrnoException =
            error instanceof Error
              ? (error as NodeJS.ErrnoException)
              : Object.assign(new Error('DNS failed'), { code: 'EAI_AGAIN' });
          if (typeof dnsError.code !== 'string') dnsError.code = 'EAI_AGAIN';
          callback(dnsError, '');
        });
    };
    agent = new Agent({
      connections: 1,
      connect: { lookup: secureLookup as never },
      headersTimeout: options.timeoutMs,
      bodyTimeout: options.timeoutMs,
    });
    const response = await request(validation.normalizedUrl, {
      method: 'POST',
      headers: options.headers,
      body: options.body,
      dispatcher: agent,
      headersTimeout: options.timeoutMs,
      bodyTimeout: options.timeoutMs,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const responseBodyExcerpt = await readExcerpt(response.body, options.responseExcerptMaxBytes);
    const outcome = classifyStatus(response.statusCode);
    const errorCode =
      response.statusCode >= 300
        ? response.statusCode < 400
          ? 'REDIRECT_NOT_FOLLOWED'
          : `HTTP_${response.statusCode}`
        : null;
    return {
      statusCode: response.statusCode,
      responseHeaders: headerMap(response.headers as Record<string, string | string[] | undefined>),
      responseBodyExcerpt,
      errorCode,
      errorMessage: errorCode ? `Endpoint returned HTTP ${response.statusCode}` : null,
      durationMs: Math.max(0, clock.now().getTime() - startedAt.getTime()),
      outcome,
      requestUrl: safeUrl,
    };
  } catch (error) {
    const classified = safeError(error);
    return {
      statusCode: null,
      responseHeaders: {},
      responseBodyExcerpt: null,
      errorCode: classified.code,
      errorMessage: classified.message,
      durationMs: Math.max(0, clock.now().getTime() - startedAt.getTime()),
      outcome: classified.outcome,
      requestUrl: safeUrl,
    };
  } finally {
    await agent?.close().catch(() => undefined);
  }
}

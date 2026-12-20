import { isIP } from 'node:net';
import { isBlockedIp } from './ip-safety.js';

export type DnsResolver = (hostname: string) => Promise<string[]>;

export interface ValidateUrlOptions {
  allowPrivate: boolean;
  resolveDns: DnsResolver;
}

export type UrlValidationResult =
  | { ok: true; normalizedUrl: string; hostname: string; resolvedIps: string[] }
  | { ok: false; reason: string };

const MAX_URL_LENGTH = 2048;

/**
 * Validates a customer webhook endpoint URL for SSRF and URL policy compliance.
 * Uses an injected DNS resolver so it remains pure and unit-testable.
 */
export async function validateEndpointUrl(
  rawUrl: string,
  options: ValidateUrlOptions,
): Promise<UrlValidationResult> {
  if (rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) {
    return { ok: false, reason: `URL must be between 1 and ${MAX_URL_LENGTH} characters` };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'URL is malformed' };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'URL must not contain userinfo credentials' };
  }

  if (parsed.protocol !== 'https:' && !(options.allowPrivate && parsed.protocol === 'http:')) {
    return {
      ok: false,
      reason: options.allowPrivate
        ? 'URL scheme must be https or http'
        : 'URL scheme must be https',
    };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname.length === 0) {
    return { ok: false, reason: 'URL must include a hostname' };
  }

  if (options.allowPrivate) {
    return {
      ok: true,
      normalizedUrl: parsed.toString(),
      hostname,
      resolvedIps: isIP(hostname) !== 0 ? [hostname] : [],
    };
  }

  if (isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      return { ok: false, reason: 'Destination IP address is not allowed' };
    }
    return {
      ok: true,
      normalizedUrl: parsed.toString(),
      hostname,
      resolvedIps: [hostname],
    };
  }

  let addresses: string[];
  try {
    addresses = await options.resolveDns(hostname);
  } catch {
    return { ok: false, reason: 'Hostname could not be resolved' };
  }

  if (addresses.length === 0) {
    return { ok: false, reason: 'Hostname resolved to no addresses' };
  }

  for (const addr of addresses) {
    if (isBlockedIp(addr)) {
      return { ok: false, reason: 'Destination resolves to a blocked IP range' };
    }
  }

  return {
    ok: true,
    normalizedUrl: parsed.toString(),
    hostname,
    resolvedIps: addresses,
  };
}

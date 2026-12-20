import { describe, it, expect } from 'vitest';
import { validateEndpointUrl } from './url-safety.js';

const publicResolver = async () => ['93.184.216.34'];

describe('validateEndpointUrl', () => {
  it('accepts a valid https URL resolving to a public IP', async () => {
    const res = await validateEndpointUrl('https://Example.COM/webhooks/pay', {
      allowPrivate: false,
      resolveDns: publicResolver,
    });
    expect(res).toEqual({
      ok: true,
      normalizedUrl: 'https://example.com/webhooks/pay',
      hostname: 'example.com',
      resolvedIps: ['93.184.216.34'],
    });
  });

  it('rejects http when allowPrivate is false, and allows it when allowPrivate is true', async () => {
    const prod = await validateEndpointUrl('http://localhost:5050/ok', {
      allowPrivate: false,
      resolveDns: async () => ['127.0.0.1'],
    });
    expect(prod.ok).toBe(false);

    const dev = await validateEndpointUrl('http://localhost:5050/ok', {
      allowPrivate: true,
      resolveDns: async () => ['127.0.0.1'],
    });
    expect(dev.ok).toBe(true);
  });

  it('rejects URLs with userinfo or exceeding 2048 characters', async () => {
    const userinfo = await validateEndpointUrl('https://user:pass@example.com/hook', {
      allowPrivate: false,
      resolveDns: publicResolver,
    });
    expect(userinfo.ok).toBe(false);

    const tooLong = await validateEndpointUrl(`https://example.com/${'a'.repeat(2040)}`, {
      allowPrivate: false,
      resolveDns: publicResolver,
    });
    expect(tooLong.ok).toBe(false);
  });

  it.each([
    'https://127.0.0.1/hook',
    'https://2130706433/hook',
    'https://0177.0.0.1/hook',
    'https://0x7f.1/hook',
    'https://[::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://[fd00:ec2::254]/latest/meta-data',
  ])('blocks private/loopback/metadata IP literal: %s', async (url) => {
    const res = await validateEndpointUrl(url, {
      allowPrivate: false,
      resolveDns: publicResolver,
    });
    expect(res.ok).toBe(false);
  });

  it('blocks a hostname that resolves to both a public and a private IP', async () => {
    const res = await validateEndpointUrl('https://dual.example.com/hook', {
      allowPrivate: false,
      resolveDns: async () => ['93.184.216.34', '10.0.0.5'],
    });
    expect(res.ok).toBe(false);
  });

  it('blocks a hostname when DNS resolution fails or returns empty', async () => {
    const failed = await validateEndpointUrl('https://missing.example.com/hook', {
      allowPrivate: false,
      resolveDns: async () => {
        throw new Error('ENOTFOUND');
      },
    });
    expect(failed.ok).toBe(false);

    const empty = await validateEndpointUrl('https://empty.example.com/hook', {
      allowPrivate: false,
      resolveDns: async () => [],
    });
    expect(empty.ok).toBe(false);
  });
});

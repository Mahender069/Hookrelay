import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { sendWebhook } from './http-delivery.service.js';

describe('safe HTTP delivery', () => {
  it('checks DNS again at socket connect time to reject a rebinding destination', async () => {
    let resolutions = 0;
    const result = await sendWebhook({
      url: 'https://hooks.example.com/hook?token=never-store-this',
      timeoutMs: 1000,
      body: '{}',
      headers: { 'content-type': 'application/json' },
      allowPrivate: false,
      responseExcerptMaxBytes: 32,
      resolveDns: async () => {
        resolutions += 1;
        return resolutions === 1 ? ['93.184.216.34'] : ['127.0.0.1'];
      },
    });
    expect(resolutions).toBeGreaterThanOrEqual(2);
    expect(result.errorCode).toBe('BLOCKED_DESTINATION');
    expect(result.requestUrl).not.toContain('token=');
  });

  it('limits the stored response body to the configured byte count', async () => {
    const server = createServer((_req, res) => res.end('x'.repeat(100)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('Test server did not bind TCP');
    try {
      const result = await sendWebhook({
        url: `http://127.0.0.1:${address.port}/response`,
        timeoutMs: 1000,
        body: '{}',
        headers: {},
        allowPrivate: true,
        responseExcerptMaxBytes: 8,
      });
      expect(result.statusCode).toBe(200);
      expect(Buffer.byteLength(result.responseBodyExcerpt ?? '', 'utf8')).toBeLessThanOrEqual(8);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('does not follow redirects', async () => {
    let redirected = false;
    const server = createServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { location: '/target' }).end();
      } else {
        redirected = true;
        res.end('followed');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('Test server did not bind TCP');
    try {
      const result = await sendWebhook({
        url: `http://127.0.0.1:${address.port}/start`,
        timeoutMs: 1000,
        body: '{}',
        headers: {},
        allowPrivate: true,
        responseExcerptMaxBytes: 32,
      });
      expect(result.statusCode).toBe(302);
      expect(result.errorCode).toBe('REDIRECT_NOT_FOLLOWED');
      expect(redirected).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

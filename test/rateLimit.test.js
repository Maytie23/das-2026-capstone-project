import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '../src/domain/errors.js';
import { createAppServer } from '../src/http/app.js';
import { Router } from '../src/http/router.js';
import { registerApiRoutes } from '../src/http/routes.js';
import {
  CHECK_IN_RATE_LIMIT,
  createCheckInRateLimiter,
  createLoginRateLimiter,
  createRateLimiter,
  getClientIp,
  parseTrustedProxyIps,
} from '../src/lib/rateLimit.js';

const requestFrom = (ip, headers = {}) => ({ socket: { remoteAddress: ip }, headers });

describe('IP rate limiter', () => {
  it('allows five login attempts, reports the wait, and resets after the rolling window', () => {
    let currentTime = 1_750_000_000_000;
    const limiter = createLoginRateLimiter({ now: () => currentTime });
    const request = requestFrom('192.0.2.10');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.deepEqual(limiter.consume(request), { allowed: true, retryAfterSeconds: 0, remaining: 4 - attempt });
    }
    assert.deepEqual(limiter.consume(request), { allowed: false, retryAfterSeconds: 900, remaining: 0 });

    currentTime += 15 * 60 * 1000;
    assert.equal(limiter.consume(request).allowed, true);
  });

  it('tracks separate IP addresses independently', () => {
    const limiter = createLoginRateLimiter({ now: () => 1_750_000_000_000 });
    const firstIp = requestFrom('192.0.2.11');
    const secondIp = requestFrom('192.0.2.12');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal(limiter.consume(firstIp).allowed, true);
      assert.equal(limiter.consume(secondIp).allowed, true);
    }
    assert.equal(limiter.consume(firstIp).allowed, false);
    assert.equal(limiter.consume(secondIp).allowed, false);
  });

  it('ignores forwarded addresses from untrusted peers and honors them only through configured proxies', () => {
    const forwarded = { 'x-forwarded-for': '198.51.100.10, 10.0.0.2' };
    assert.equal(getClientIp(requestFrom('192.0.2.2', forwarded)), '192.0.2.2');
    assert.equal(
      getClientIp(requestFrom('10.0.0.1', forwarded), parseTrustedProxyIps('10.0.0.1,10.0.0.2')),
      '198.51.100.10',
    );
    assert.equal(getClientIp(requestFrom('10.0.0.1', { 'x-forwarded-for': 'not-an-ip' }), ['10.0.0.1']), '10.0.0.1');
  });

  it('rejects invalid trusted-proxy configuration and safely handles invalid request IPs', () => {
    assert.throws(() => parseTrustedProxyIps('not-an-ip'), /Invalid trusted proxy IP/);
    assert.equal(getClientIp(requestFrom('not-an-ip', { 'x-forwarded-for': '198.51.100.20' })), null);

    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => 1_000 });
    assert.equal(limiter.consume(requestFrom('not-an-ip')).allowed, true);
    assert.equal(limiter.consume(requestFrom('also-not-an-ip')).allowed, false);
  });

  it('exposes the reusable 30-attempt-per-minute check-in limiter without an endpoint', () => {
    let currentTime = 1_750_000_000_000;
    const limiter = createCheckInRateLimiter({ now: () => currentTime });
    assert.deepEqual(CHECK_IN_RATE_LIMIT, { limit: 30, windowMs: 60_000 });
    for (let attempt = 0; attempt < 30; attempt += 1) {
      assert.equal(limiter.consume(requestFrom('192.0.2.30')).allowed, true);
    }
    assert.deepEqual(limiter.consume(requestFrom('192.0.2.30')), {
      allowed: false,
      retryAfterSeconds: 60,
      remaining: 0,
    });
    currentTime += 60_000;
    assert.equal(limiter.consume(requestFrom('192.0.2.30')).allowed, true);
  });
});

describe('login rate limit API', () => {
  let loginCalls = 0;
  const router = registerApiRoutes(new Router(), {
    eventService: {},
    bookingService: {},
    waitlistService: {},
    authService: {
      login: async () => {
        loginCalls += 1;
        throw new DomainError('INVALID_CREDENTIALS', 'Wrong email or password');
      },
      signup: async () => ({}),
      me: async () => ({}),
    },
    authSecret: 'login-api-test-secret-00000000001',
    now: () => 1_750_000_000_000,
    repository: { findUserById: async () => null },
  });
  const server = createAppServer({ router });
  let baseUrl;

  before(async () => {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it('rejects the sixth attempt before login processing and provides Retry-After', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `198.51.100.${attempt + 1}`,
        },
        body: JSON.stringify({ email: 'missing@example.test', password: 'wrong-password' }),
      });
      assert.equal(response.status, 401);
    }
    assert.equal(loginCalls, 5);

    const limited = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.99',
      },
      body: JSON.stringify({ email: 'missing@example.test', password: 'wrong-password' }),
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '900');
    assert.equal(limited.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(limited.headers.get('content-security-policy'));
    assert.deepEqual(await limited.json(), {
      error: { code: 'RATE_LIMITED', message: 'Too many login attempts. Try again later.' },
    });
    assert.equal(loginCalls, 5);
  });
});

import { isIP } from 'node:net';

export const LOGIN_RATE_LIMIT = Object.freeze({ limit: 5, windowMs: 15 * 60 * 1000 });
export const CHECK_IN_RATE_LIMIT = Object.freeze({ limit: 30, windowMs: 60 * 1000 });

function normalizeIp(value) {
  if (typeof value !== 'string') return null;
  const address = value.trim();
  if (isIP(address) === 0) return null;
  return address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : address.toLowerCase();
}

export function parseTrustedProxyIps(value = '') {
  const entries = value instanceof Set || Array.isArray(value) ? [...value] : String(value).split(',');
  const addresses = new Set();
  for (const entry of entries) {
    const trimmed = String(entry).trim();
    if (!trimmed) continue;
    const address = normalizeIp(trimmed);
    if (!address) throw new TypeError(`Invalid trusted proxy IP address: ${trimmed}`);
    addresses.add(address);
  }
  return addresses;
}

export function getClientIp(request, trustedProxyIps = []) {
  const peer = normalizeIp(request?.socket?.remoteAddress);
  if (!peer) return null;

  const trusted = trustedProxyIps instanceof Set ? trustedProxyIps : parseTrustedProxyIps(trustedProxyIps);
  if (!trusted.has(peer)) return peer;

  const forwarded = request?.headers?.['x-forwarded-for'];
  if (typeof forwarded !== 'string' || !forwarded.trim()) return peer;
  const chain = forwarded.split(',').map(normalizeIp);
  if (chain.some((address) => !address)) return peer;

  for (let index = chain.length - 1; index >= 0; index -= 1) {
    if (!trusted.has(chain[index])) return chain[index];
  }
  return peer;
}

function clockValue(now) {
  const value = now();
  const timestamp = value instanceof Date ? value.getTime() : value;
  if (!Number.isSafeInteger(timestamp)) throw new TypeError('Rate limiter clock must return an integer timestamp');
  return timestamp;
}

export function createRateLimiter({ limit, windowMs, now = Date.now, trustedProxyIps = [] }) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Rate limit must be a positive integer');
  if (!Number.isSafeInteger(windowMs) || windowMs < 1) throw new RangeError('Rate-limit window must be a positive integer');
  if (typeof now !== 'function') throw new TypeError('Rate limiter clock must be a function');

  const trusted = parseTrustedProxyIps(trustedProxyIps);
  const attemptsByIp = new Map();
  let operations = 0;

  function consume(request) {
    const currentTime = clockValue(now);
    const ip = getClientIp(request, trusted) ?? 'unknown';
    const cutoff = currentTime - windowMs;
    const attempts = (attemptsByIp.get(ip) ?? []).filter((timestamp) => timestamp > cutoff);

    if (attempts.length >= limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((attempts[0] + windowMs - currentTime) / 1000));
      attemptsByIp.set(ip, attempts);
      return { allowed: false, retryAfterSeconds, remaining: 0 };
    }

    attempts.push(currentTime);
    attemptsByIp.set(ip, attempts);

    operations += 1;
    if (operations % 256 === 0) {
      for (const [address, timestamps] of attemptsByIp) {
        if (timestamps.every((timestamp) => timestamp <= cutoff)) attemptsByIp.delete(address);
      }
    }

    return { allowed: true, retryAfterSeconds: 0, remaining: limit - attempts.length };
  }

  return Object.freeze({ consume, limit, windowMs });
}

export function createLoginRateLimiter({ now, trustedProxyIps } = {}) {
  return createRateLimiter({ ...LOGIN_RATE_LIMIT, now, trustedProxyIps });
}

export function createCheckInRateLimiter({ now, trustedProxyIps } = {}) {
  return createRateLimiter({ ...CHECK_IN_RATE_LIMIT, now, trustedProxyIps });
}

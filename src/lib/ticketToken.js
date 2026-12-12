import { createHmac, timingSafeEqual } from 'node:crypto';

const BOOKING_REFERENCE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;
const MAX_TOKEN_LENGTH = 2048;
const SIGNING_SECRET_MIN_BYTES = 32;

function assertSigningSecret(secret, authSecret) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < SIGNING_SECRET_MIN_BYTES) {
    throw new TypeError('TICKET_SIGNING_SECRET must be set to a string of at least 32 bytes');
  }
  if (secret === authSecret || (process.env.AUTH_SECRET && secret === process.env.AUTH_SECRET)) {
    throw new TypeError('TICKET_SIGNING_SECRET must be different from AUTH_SECRET');
  }
}

function timestampInMilliseconds(value) {
  const timestamp = value instanceof Date ? value.getTime() : value;
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new TypeError('Ticket issued-at time must be a non-negative integer timestamp in milliseconds');
  }
  return timestamp;
}

function decodeBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value ? decoded : null;
}

export function createTicketTokenSigner(
  secret = process.env.TICKET_SIGNING_SECRET,
  { now = Date.now, authSecret = process.env.AUTH_SECRET } = {},
) {
  assertSigningSecret(secret, authSecret);
  if (typeof now !== 'function') throw new TypeError('Ticket signer clock must be a function');

  function sign(reference) {
    if (typeof reference !== 'string' || !BOOKING_REFERENCE_PATTERN.test(reference)) {
      throw new TypeError('Ticket booking reference is invalid');
    }

    const payload = {
      reference,
      issuedAt: timestampInMilliseconds(now()),
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
    return `${encodedPayload}.${signature}`;
  }

  function verify(token) {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;

    const [encodedPayload, encodedSignature] = parts;
    const payloadBytes = decodeBase64Url(encodedPayload);
    const signatureBytes = decodeBase64Url(encodedSignature);
    if (!payloadBytes || !signatureBytes) return null;

    const expectedSignature = createHmac('sha256', secret).update(encodedPayload).digest();
    if (signatureBytes.length !== expectedSignature.length || !timingSafeEqual(signatureBytes, expectedSignature)) {
      return null;
    }

    let payload;
    try {
      payload = JSON.parse(payloadBytes.toString('utf8'));
    } catch {
      return null;
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      Object.keys(payload).length !== 2 ||
      typeof payload.reference !== 'string' ||
      !BOOKING_REFERENCE_PATTERN.test(payload.reference) ||
      !Number.isSafeInteger(payload.issuedAt) ||
      payload.issuedAt < 0
    ) {
      return null;
    }

    return { reference: payload.reference, issuedAt: payload.issuedAt };
  }

  return Object.freeze({ sign, verify });
}

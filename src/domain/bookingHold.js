import { DomainError } from './errors.js';

export const UNPAID_BOOKING_HOLD_MS = 15 * 60 * 1000;

function toTimestamp(value, field) {
  const timestamp = value instanceof Date
    ? value.getTime()
    : typeof value === 'string'
      ? Date.parse(value)
      : Number.NaN;
  if (!Number.isFinite(timestamp)) {
    throw new DomainError('VALIDATION', `${field} must be a valid date`);
  }
  return timestamp;
}

export function isPendingBookingExpired({ createdAt, now }) {
  const createdTime = toTimestamp(createdAt, 'createdAt');
  const nowTime = toTimestamp(now, 'now');
  return nowTime >= createdTime + UNPAID_BOOKING_HOLD_MS;
}

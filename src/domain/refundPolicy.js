import { DomainError } from './errors.js';

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;

function toTimestamp(value, field) {
  let timestamp;
  if (value instanceof Date) {
    timestamp = value.getTime();
  } else if (typeof value === 'number') {
    timestamp = Number.isFinite(value) ? new Date(value).getTime() : Number.NaN;
  } else if (typeof value === 'string' && value.trim() !== '') {
    timestamp = Date.parse(value);
    const isoDate = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(value);
    if (isoDate) {
      const [, yearText, monthText, dayText] = isoDate;
      const year = Number(yearText);
      const month = Number(monthText);
      const day = Number(dayText);
      const calendarDate = new Date(0);
      calendarDate.setUTCHours(0, 0, 0, 0);
      calendarDate.setUTCFullYear(year, month - 1, day);
      if (
        calendarDate.getUTCFullYear() !== year
        || calendarDate.getUTCMonth() !== month - 1
        || calendarDate.getUTCDate() !== day
      ) {
        timestamp = Number.NaN;
      }
    }
  }

  if (!Number.isFinite(timestamp)) {
    throw new DomainError('VALIDATION', `${field} must be a valid date`);
  }
  return timestamp;
}

function getEventWindow(startsAt, now) {
  const startTime = toTimestamp(startsAt, 'startsAt');
  const currentTime = toTimestamp(now, 'now');

  if (currentTime >= startTime) {
    throw new DomainError('EVENT_STARTED', 'The event has already started');
  }

  return { startTime, currentTime };
}

export function assertEventNotStarted({ startsAt, now }) {
  getEventWindow(startsAt, now);
}

export function calculateRefund({ amountCents, startsAt, now }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new DomainError('VALIDATION', 'amountCents must be a non-negative safe integer');
  }

  const { startTime, currentTime } = getEventWindow(startsAt, now);
  const timeUntilEvent = startTime - currentTime;
  if (timeUntilEvent >= 7 * DAY_IN_MILLISECONDS) return amountCents;
  if (timeUntilEvent >= 2 * DAY_IN_MILLISECONDS) return Math.floor(amountCents / 2);
  return 0;
}

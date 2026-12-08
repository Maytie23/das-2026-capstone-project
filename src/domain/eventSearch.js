// Pure functions: events in, events out. No store, no side effects.
// That makes them trivial to test and reuse (the API and the UI can share them).

import { mergeSort } from './sorting.js';
import { DomainError } from './errors.js';

// A summary is what the event list shows: the event plus numbers from its tiers.
export function summarizeEvent(event, tiers) {
  return {
    id: event.id,
    title: event.title,
    city: event.city,
    venue: event.venue,
    startsAt: event.startsAt,
    status: event.status,
    tierCount: tiers.length,
    minPriceCents: tiers.length ? Math.min(...tiers.map((t) => t.priceCents)) : null,
    seatsLeft: tiers.reduce((total, t) => total + (t.capacity - t.sold - (t.offeredQuantity ?? 0)), 0),
  };
}

function dateTimestamp(value) {
  if (typeof value !== 'string') return Number.NaN;
  const datePart = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(value)?.[1];
  const time = Date.parse(value);
  const datePartTime = datePart ? Date.parse(`${datePart}T00:00:00.000Z`) : Number.NaN;
  if (
    !datePart
    || Number.isNaN(time)
    || Number.isNaN(datePartTime)
    || new Date(datePartTime).toISOString().slice(0, 10) !== datePart
  ) {
    return Number.NaN;
  }
  return time;
}

function parseDate(value, field, { endOfDay = false } = {}) {
  const time = dateTimestamp(value);
  if (Number.isNaN(time)) {
    throw new DomainError('VALIDATION', `${field} must be a valid ISO date`);
  }

  // "2026-12-05" as an upper bound should include the whole of the 5th.
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  return endOfDay && isDateOnly ? time + 24 * 60 * 60 * 1000 - 1 : time;
}

const FILTER_KEYS = new Set(['q', 'city', 'from', 'to', 'maxPriceCents', 'onlyAvailable']);

export function filterEvents(summaries, criteria = {}) {
  if (!Array.isArray(summaries)) {
    throw new DomainError('VALIDATION', 'summaries must be an array');
  }
  if (criteria === null || typeof criteria !== 'object' || Array.isArray(criteria)) {
    throw new DomainError('VALIDATION', 'filter criteria must be an object');
  }

  for (const key of Object.keys(criteria)) {
    if (!FILTER_KEYS.has(key)) {
      throw new DomainError('VALIDATION', `Unsupported event filter: ${key}`);
    }
  }

  const { q, city, from, to, maxPriceCents, onlyAvailable } = criteria;
  if (q !== undefined && typeof q !== 'string') {
    throw new DomainError('VALIDATION', 'q must be text');
  }
  if (city !== undefined && typeof city !== 'string') {
    throw new DomainError('VALIDATION', 'city must be text');
  }
  if (onlyAvailable !== undefined && typeof onlyAvailable !== 'boolean') {
    throw new DomainError('VALIDATION', 'onlyAvailable must be a boolean');
  }

  const text = q?.trim().toLowerCase();
  const wantedCity = city?.trim().toLowerCase();
  const fromTime = from === undefined || from === '' ? undefined : parseDate(from, 'from');
  const toTime = to === undefined || to === '' ? undefined : parseDate(to, 'to', { endOfDay: true });

  if (maxPriceCents !== undefined && (!Number.isSafeInteger(maxPriceCents) || maxPriceCents < 0)) {
    throw new DomainError('VALIDATION', 'maxPriceCents must be a whole number of cents');
  }

  return summaries.filter((event) => {
    if (!event || typeof event !== 'object') return false;

    const title = typeof event.title === 'string' ? event.title : '';
    const venue = typeof event.venue === 'string' ? event.venue : '';
    const eventCity = typeof event.city === 'string' ? event.city : '';
    if (text && !`${title} ${venue}`.toLowerCase().includes(text)) return false;
    if (wantedCity && eventCity.trim().toLowerCase() !== wantedCity) return false;

    if (fromTime !== undefined || toTime !== undefined) {
      const startsAt = dateTimestamp(event.startsAt);
      if (Number.isNaN(startsAt)) return false;
      if (fromTime !== undefined && startsAt < fromTime) return false;
      if (toTime !== undefined && startsAt > toTime) return false;
    }

    if (maxPriceCents !== undefined) {
      if (!Number.isSafeInteger(event.minPriceCents) || event.minPriceCents < 0 || event.minPriceCents > maxPriceCents) {
        return false;
      }
    }
    if (onlyAvailable && (!Number.isSafeInteger(event.seatsLeft) || event.seatsLeft <= 0)) return false;
    return true;
  });
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const textValue = (value) => (typeof value === 'string' ? value : '');

// Tie-breaker so the order is always the same, even when the main keys are equal.
const byTitleThenId = (a, b) =>
  compareText(textValue(a.title).toLowerCase(), textValue(b.title).toLowerCase())
  || compareText(textValue(a.id), textValue(b.id));

const SORTERS = {
  // ISO date strings sort correctly as plain text.
  date: (a, b) => compareText(a.startsAt, b.startsAt) || byTitleThenId(a, b),
  // Events with no tiers have no price: put them last.
  price: (a, b) => {
    const priceA = a.minPriceCents ?? Infinity;
    const priceB = b.minPriceCents ?? Infinity;
    return (priceA === priceB ? 0 : priceA < priceB ? -1 : 1) || byTitleThenId(a, b);
  },
  // Most seats left first.
  availability: (a, b) => b.seatsLeft - a.seatsLeft || byTitleThenId(a, b),
};

export const SORT_OPTIONS = Object.keys(SORTERS);

export function sortEvents(summaries, sortBy = 'date') {
  if (!Array.isArray(summaries)) {
    throw new DomainError('VALIDATION', 'summaries must be an array');
  }
  if (!Object.hasOwn(SORTERS, sortBy)) {
    throw new DomainError('VALIDATION', `sort must be one of: ${SORT_OPTIONS.join(', ')}`);
  }
  return mergeSort(summaries, SORTERS[sortBy]);
}

export function searchEvents(summaries, criteria = {}, sortBy = 'date') {
  return sortEvents(filterEvents(summaries, criteria), sortBy);
}

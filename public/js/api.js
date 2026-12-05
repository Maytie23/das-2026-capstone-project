// The API seam. Pages call only these functions and never call fetch.
// For now they read from mockData.js and return the same shapes as the real API
// (docs/api-examples.md). In Build 7 this ONE file switches to fetch('/api/...').

import { mockEvents } from './mockData.js';

const DELAY_MS = 300;          // pretend network time, so pages need a loading state
const HOLD_SECONDS = 10 * 60;  // how long a pending booking holds its seats (mock only)
const SUCCESS_TOKEN = 'tok_success';
const DECLINED_TOKEN = 'tok_declined';

// A working copy, so bookings change what the pages see.
const events = structuredClone(mockEvents);
const bookings = new Map();
let bookingCounter = 0;

function wait() {
  return new Promise((resolve) => setTimeout(resolve, DELAY_MS));
}

// Same shape as the real error body: { code, message }, plus the HTTP status.
function apiError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function copy(value) {
  return structuredClone(value);
}

function lowestPrice(event) {
  return Math.min(...event.tiers.map((t) => t.priceCents));
}

function seatsLeft(event) {
  return event.tiers.reduce((sum, t) => sum + t.seatsLeft, 0);
}

function validationError(message) {
  return apiError(400, 'VALIDATION', message);
}

function dateBoundary(value, field, { endOfDay = false } = {}) {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw validationError(`${field} must be a valid ISO date`);

  const datePart = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(value)?.[1];
  const time = Date.parse(value);
  const datePartTime = datePart ? Date.parse(`${datePart}T00:00:00.000Z`) : Number.NaN;
  if (
    !datePart
    || Number.isNaN(time)
    || Number.isNaN(datePartTime)
    || new Date(datePartTime).toISOString().slice(0, 10) !== datePart
  ) {
    throw validationError(`${field} must be a valid ISO date`);
  }

  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  return endOfDay && isDateOnly ? time + 24 * 60 * 60 * 1000 - 1 : time;
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byTitleThenId = (a, b) =>
  compareText(a.title.toLowerCase(), b.title.toLowerCase()) || compareText(a.id, b.id);

const SORTERS = {
  date: (a, b) => compareText(a.startsAt, b.startsAt) || byTitleThenId(a, b),
  price: (a, b) => {
    const priceA = lowestPrice(a);
    const priceB = lowestPrice(b);
    return (priceA === priceB ? 0 : priceA < priceB ? -1 : 1) || byTitleThenId(a, b);
  },
  availability: (a, b) => seatsLeft(b) - seatsLeft(a) || byTitleThenId(a, b),
};

// GET /api/events -> { events: [...] }
export async function listEvents({
  q = '',
  city = '',
  from,
  to,
  maxPriceCents,
  onlyAvailable = false,
  sort = 'date',
} = {}) {
  await wait();
  if (typeof q !== 'string') throw validationError('q must be text');
  if (typeof city !== 'string') throw validationError('city must be text');
  if (maxPriceCents !== undefined && (!Number.isSafeInteger(maxPriceCents) || maxPriceCents < 0)) {
    throw validationError('maxPriceCents must be a non-negative whole number of cents');
  }
  if (typeof onlyAvailable !== 'boolean') throw validationError('onlyAvailable must be a boolean');
  if (!Object.hasOwn(SORTERS, sort)) {
    throw validationError('sort must be one of: date, price, availability');
  }

  const fromTime = dateBoundary(from, 'from');
  const toTime = dateBoundary(to, 'to', { endOfDay: true });
  if (fromTime !== undefined && toTime !== undefined && fromTime > toTime) {
    throw validationError('from must be on or before to');
  }

  const needle = q.trim().toLowerCase();
  let result = events.filter((e) => e.status === 'published');
  if (needle) result = result.filter((e) => `${e.title} ${e.venue}`.toLowerCase().includes(needle));
  if (city) result = result.filter((e) => e.city.toLowerCase() === city.toLowerCase());
  if (fromTime !== undefined || toTime !== undefined) {
    result = result.filter((e) => {
      const startsAt = Date.parse(e.startsAt);
      if (Number.isNaN(startsAt)) return false;
      if (fromTime !== undefined && startsAt < fromTime) return false;
      if (toTime !== undefined && startsAt > toTime) return false;
      return true;
    });
  }
  if (Number.isFinite(maxPriceCents)) result = result.filter((e) => lowestPrice(e) <= maxPriceCents);
  if (onlyAvailable) result = result.filter((e) => seatsLeft(e) > 0);

  result = [...result].sort(SORTERS[sort]);
  return { events: copy(result) };
}

// GET /api/events/:id -> the event with its tiers
export async function getEvent(id) {
  await wait();
  const event = events.find((e) => e.id === id && e.status === 'published');
  if (!event) throw apiError(404, 'NOT_FOUND', 'No such event');
  return copy(event);
}

// POST /api/bookings -> a pending booking
export async function createBooking({ tierId, quantity }) {
  await wait();
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
    throw apiError(400, 'VALIDATION', 'Quantity must be a whole number from 1 to 10');
  }
  const event = events.find((e) => e.tiers.some((t) => t.id === tierId));
  const tier = event?.tiers.find((t) => t.id === tierId);
  if (!tier) throw apiError(404, 'NOT_FOUND', 'No such ticket tier');
  if (quantity > tier.seatsLeft) {
    throw apiError(409, 'SOLD_OUT', `Only ${tier.seatsLeft} ticket(s) left in ${tier.name}`);
  }
  tier.sold += quantity;
  tier.seatsLeft -= quantity;

  bookingCounter += 1;
  const booking = {
    reference: `BK-${String(bookingCounter).padStart(4, '0')}`,
    eventId: event.id,
    tierId,
    quantity,
    amountCents: tier.priceCents * quantity,
    status: 'pending',
    holdUntil: new Date(Date.now() + HOLD_SECONDS * 1000).toISOString(), // the real API gets this in Build 8
  };
  bookings.set(booking.reference, booking);
  return copy(booking);
}

// POST /api/bookings/:reference/pay. Only the two mock payment tokens are valid.
export async function pay(reference, paymentToken) {
  await wait();
  const booking = bookings.get(reference);
  if (!booking) throw apiError(404, 'NOT_FOUND', 'No such booking');
  if (booking.status === 'paid') {
    throw apiError(409, 'INVALID_TRANSITION', 'Booking has already been paid');
  }
  const holdUntil = Date.parse(booking.holdUntil);
  if (!Number.isFinite(holdUntil) || Date.now() >= holdUntil) {
    throw apiError(409, 'HOLD_EXPIRED', 'The booking hold has expired');
  }
  if (paymentToken !== SUCCESS_TOKEN && paymentToken !== DECLINED_TOKEN) {
    throw validationError('paymentToken must be a supported mock payment token');
  }
  if (paymentToken === DECLINED_TOKEN) {
    // The booking stays pending, so the user can try again.
    throw apiError(402, 'PAYMENT_DECLINED', 'Card declined');
  }
  booking.status = 'paid';
  return copy(booking);
}

// The API seam. Pages use these functions and never call fetch directly.

import { ApiError, requestJson } from './http.js';
import { session as defaultSession } from './session.js';

const DISPLAY_HOLD_MS = 15 * 60 * 1000;
const MAX_PAGE_SIZE = 100;

function withDisplayHoldUntil(booking) {
  if (booking.holdUntil !== undefined) return booking;
  const createdAt = Date.parse(booking.createdAt);
  return {
    ...booking,
    // This is a frontend-only display deadline; the backend does not enforce it.
    holdUntil: Number.isFinite(createdAt) ? new Date(createdAt + DISPLAY_HOLD_MS).toISOString() : undefined,
  };
}

export function createApiClient({ fetchImpl = globalThis.fetch, session = defaultSession } = {}) {
  async function request(path, { method = 'GET', body, auth = 'none' } = {}) {
    const token = auth === 'none' ? null : session.getToken();
    if (auth === 'required' && !token) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Log in to continue.');
    }

    return requestJson(fetchImpl, path, {
      method,
      body,
      token,
      onUnauthorized: token ? () => session.clear() : undefined,
    });
  }

  function saveAuthentication(result) {
    if (typeof result.token !== 'string' || !result.user || typeof result.user !== 'object') {
      throw new ApiError(200, 'INVALID_RESPONSE', 'The server returned an invalid sign-in response.');
    }
    session.save(result.token);
    return result;
  }

  return {
    async listEvents({
      q = '',
      city = '',
      from,
      to,
      maxPriceCents,
      onlyAvailable = false,
      sort = 'date',
      limit = MAX_PAGE_SIZE,
      offset = 0,
    } = {}) {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries({
        q,
        city,
        from,
        to,
        maxPriceCents,
        onlyAvailable,
        sort,
        limit,
        offset,
      })) {
        if (value !== undefined) query.set(key, String(value));
      }
      return request(`/api/events?${query.toString()}`);
    },

    getEvent(id) {
      return request(`/api/events/${encodeURIComponent(id)}`, { auth: 'optional' });
    },

    async createBooking(input) {
      const booking = await request('/api/bookings', { method: 'POST', body: input, auth: 'required' });
      return withDisplayHoldUntil(booking);
    },

    pay(reference, paymentToken) {
      return request(`/api/bookings/${encodeURIComponent(reference)}/pay`, {
        method: 'POST',
        body: { paymentToken },
        auth: 'required',
      });
    },

    async signup(input) {
      return saveAuthentication(await request('/api/auth/signup', { method: 'POST', body: input }));
    },

    async login(credentials) {
      return saveAuthentication(await request('/api/auth/login', { method: 'POST', body: credentials }));
    },

    getCurrentUser() {
      return request('/api/auth/me', { auth: 'required' });
    },

    listBookings() {
      return request('/api/bookings', { auth: 'required' });
    },

    getTicketToken(reference) {
      return request(`/api/bookings/${encodeURIComponent(reference)}/ticket-token`, { auth: 'required' });
    },

    getBooking(reference) {
      return request(`/api/bookings/${encodeURIComponent(reference)}`, { auth: 'required' });
    },

    previewCancellation(reference) {
      return request(`/api/bookings/${encodeURIComponent(reference)}/cancellation-preview`, { auth: 'required' });
    },

    cancelBooking(reference, expectedRefundAmountCents) {
      return request(`/api/bookings/${encodeURIComponent(reference)}/cancel`, {
        method: 'POST',
        auth: 'required',
        ...(expectedRefundAmountCents === undefined
          ? {}
          : { body: { expectedRefundAmountCents } }),
      });
    },

    listMyEvents() {
      return request('/api/my/events', { auth: 'required' });
    },

    listMyReservations() {
      return request('/api/my/reservations', { auth: 'required' });
    },

    createEvent(input) {
      return request('/api/events', { method: 'POST', body: input, auth: 'required' });
    },

    createTier(eventId, input) {
      return request(`/api/events/${encodeURIComponent(eventId)}/tiers`, {
        method: 'POST',
        body: input,
        auth: 'required',
      });
    },

    publishEvent(eventId) {
      return request(`/api/events/${encodeURIComponent(eventId)}/publish`, {
        method: 'POST',
        auth: 'required',
      });
    },

    unpublishEvent(eventId) {
      return request(`/api/events/${encodeURIComponent(eventId)}/unpublish`, {
        method: 'POST',
        auth: 'required',
      });
    },
    joinWaitlist(tierId, quantity) {
      return request(`/api/tiers/${encodeURIComponent(tierId)}/waitlist`, {
        method: 'POST',
        body: { quantity },
        auth: 'required',
      });
    },
    leaveWaitlist(entryId) {
      return request(`/api/waitlist/${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
        auth: 'required',
      });
    },
    listWaitlist() {
      return request('/api/waitlist', { auth: 'required' });
    },
    acceptWaitlistOffer(offerId) {
      return request(`/api/offers/${encodeURIComponent(offerId)}/accept`, {
        method: 'POST',
        auth: 'required',
      });
    },
    declineWaitlistOffer(offerId) {
      return request(`/api/offers/${encodeURIComponent(offerId)}/decline`, {
        method: 'POST',
        auth: 'required',
      });
    },
    checkIn(eventId, token) {
      return request('/api/checkin', {
        method: 'POST',
        body: { eventId, token },
        auth: 'required',
      });
    },
  };
}

const api = createApiClient();

export const listEvents = (...args) => api.listEvents(...args);
export const getEvent = (...args) => api.getEvent(...args);
export const createBooking = (...args) => api.createBooking(...args);
export const pay = (...args) => api.pay(...args);
export const signup = (...args) => api.signup(...args);
export const login = (...args) => api.login(...args);
export const getCurrentUser = (...args) => api.getCurrentUser(...args);
export const listBookings = (...args) => api.listBookings(...args);
export const getTicketToken = (...args) => api.getTicketToken(...args);
export const getBooking = (...args) => api.getBooking(...args);
export const previewCancellation = (...args) => api.previewCancellation(...args);
export const cancelBooking = (...args) => api.cancelBooking(...args);
export const listMyEvents = (...args) => api.listMyEvents(...args);
export const listMyReservations = (...args) => api.listMyReservations(...args);
export const createEvent = (...args) => api.createEvent(...args);
export const createTier = (...args) => api.createTier(...args);
export const publishEvent = (...args) => api.publishEvent(...args);
export const unpublishEvent = (...args) => api.unpublishEvent(...args);
export const joinWaitlist = (...args) => api.joinWaitlist(...args);
export const leaveWaitlist = (...args) => api.leaveWaitlist(...args);
export const listWaitlist = (...args) => api.listWaitlist(...args);
export const acceptWaitlistOffer = (...args) => api.acceptWaitlistOffer(...args);
export const declineWaitlistOffer = (...args) => api.declineWaitlistOffer(...args);
export const checkIn = (...args) => api.checkIn(...args);

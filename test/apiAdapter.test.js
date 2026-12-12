import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createApiClient } from '../public/js/api.js';
import { ApiError } from '../public/js/http.js';
import { createSession } from '../public/js/session.js';

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    values,
  };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function makeSession(token = null) {
  const session = createSession({ storage: createStorage(), fetchImpl: async () => jsonResponse({}) });
  if (token) session.save(token);
  return session;
}

describe('real API adapter', () => {
  it('requests public event summaries with filters and keeps money in cents', async () => {
    let requestUrl;
    let requestOptions;
    const summary = {
      id: 'evt-1',
      title: 'Lagos Meetup',
      city: 'Lagos',
      venue: 'Hall',
      startsAt: '2026-12-10T18:00:00Z',
      status: 'published',
      tierCount: 1,
      minPriceCents: 250_000,
      seatsLeft: 8,
    };
    const api = createApiClient({
      session: makeSession(),
      fetchImpl: async (url, options) => {
        requestUrl = url;
        requestOptions = options;
        return jsonResponse({ events: [summary], total: 1, limit: 100, offset: 0 });
      },
    });

    const result = await api.listEvents({
      q: 'meetup',
      city: 'Lagos',
      from: '2026-12-01',
      to: '2026-12-31',
      maxPriceCents: 250_000,
      onlyAvailable: true,
      sort: 'price',
    });

    const url = new URL(requestUrl, 'http://localhost');
    assert.equal(url.pathname, '/api/events');
    assert.equal(url.searchParams.get('q'), 'meetup');
    assert.equal(url.searchParams.get('city'), 'Lagos');
    assert.equal(url.searchParams.get('from'), '2026-12-01');
    assert.equal(url.searchParams.get('to'), '2026-12-31');
    assert.equal(url.searchParams.get('maxPriceCents'), '250000');
    assert.equal(url.searchParams.get('onlyAvailable'), 'true');
    assert.equal(url.searchParams.get('sort'), 'price');
    assert.equal(url.searchParams.get('limit'), '100');
    assert.equal(requestOptions.method, 'GET');
    assert.deepEqual(result.events, [summary]);
    assert.equal(result.events[0].minPriceCents, 250_000);
    assert.equal('tiers' in result.events[0], false);
  });

  it('loads real ticket tiers separately from an event summary', async () => {
    const session = makeSession();
    const api = createApiClient({
      session,
      fetchImpl: async (url) => {
        assert.equal(url, '/api/events/event%2Fone');
        return jsonResponse({
          id: 'event/one',
          title: 'Event',
          minPriceCents: 250_000,
          seatsLeft: 2,
          tiers: [{ id: 'tier-1', name: 'General', priceCents: 250_000, seatsLeft: 2 }],
        });
      },
    });

    const event = await api.getEvent('event/one');
    assert.equal(event.tiers[0].id, 'tier-1');
    assert.equal(event.tiers[0].priceCents, 250_000);
  });

  it('serializes signup and login, saves only the returned token, and clears it on logout', async () => {
    const storage = createStorage();
    const session = createSession({ storage, fetchImpl: async () => jsonResponse({}) });
    const calls = [];
    const api = createApiClient({
      session,
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        const token = calls.length === 1 ? 'signup-token' : 'login-token';
        return jsonResponse({ token, user: { id: 'user-1', name: 'Ada', email: 'ada@example.test', role: 'attendee' } });
      },
    });

    await api.signup({ name: 'Ada', email: 'ada@example.test', password: 'password-1' });
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      name: 'Ada',
      email: 'ada@example.test',
      password: 'password-1',
    });
    assert.equal(calls[0].options.headers['content-type'], 'application/json');
    assert.equal(session.getToken(), 'signup-token');

    await api.login({ email: 'ada@example.test', password: 'password-2' });
    assert.deepEqual(JSON.parse(calls[1].options.body), {
      email: 'ada@example.test',
      password: 'password-2',
    });
    assert.equal(session.getToken(), 'login-token');
    assert.deepEqual([...storage.values.values()], ['login-token']);

    session.clear();
    assert.equal(session.getToken(), null);
  });

  it('attaches bearer tokens to protected requests and rejects missing tokens before fetch', async () => {
    let calls = 0;
    const apiWithoutToken = createApiClient({
      session: makeSession(),
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse({ bookings: [] });
      },
    });

    await assert.rejects(
      apiWithoutToken.listBookings(),
      (error) => error.status === 401 && error.code === 'UNAUTHENTICATED',
    );
    assert.equal(calls, 0);

    const apiWithToken = createApiClient({
      session: makeSession('attendee-token'),
      fetchImpl: async (url, options) => {
        calls += 1;
        assert.equal(url, '/api/bookings');
        assert.equal(options.headers.Authorization, 'Bearer attendee-token');
        return jsonResponse({ bookings: [] });
      },
    });
    assert.deepEqual(await apiWithToken.listBookings(), { bookings: [] });
    assert.equal(calls, 1);
  });

  it('uses the existing organizer and attendee routes with bearer authentication', async () => {
    const expectedPaths = [
      ['GET', '/api/auth/me'],
      ['GET', '/api/bookings'],
      ['GET', '/api/bookings/REF%2F1'],
      ['GET', '/api/my/events'],
      ['POST', '/api/events'],
      ['POST', '/api/events/event%2F1/tiers'],
      ['POST', '/api/events/event%2F1/publish'],
      ['POST', '/api/events/event%2F1/unpublish'],
    ];
    const calls = [];
    const api = createApiClient({
      session: makeSession('signed-token'),
      fetchImpl: async (url, options) => {
        calls.push([options.method, url]);
        assert.equal(options.headers.Authorization, 'Bearer signed-token');
        return jsonResponse({});
      },
    });

    await api.getCurrentUser();
    await api.listBookings();
    await api.getBooking('REF/1');
    await api.listMyEvents();
    await api.createEvent({ title: 'Event' });
    await api.createTier('event/1', { name: 'General', priceCents: 25_000, capacity: 10 });
    await api.publishEvent('event/1');
    await api.unpublishEvent('event/1');
    assert.deepEqual(calls, expectedPaths);
  });

  it('retrieves a ticket token through the authenticated booking route', async () => {
    let request;
    const api = createApiClient({
      session: makeSession('attendee-token'),
      fetchImpl: async (url, options) => {
        request = { url, options };
        return jsonResponse({ token: 'signed.ticket-token' });
      },
    });

    assert.deepEqual(await api.getTicketToken('REF/1'), { token: 'signed.ticket-token' });
    assert.equal(request.url, '/api/bookings/REF%2F1/ticket-token');
    assert.equal(request.options.method, 'GET');
    assert.equal(request.options.headers.Authorization, 'Bearer attendee-token');
  });

  it('submits check-in using the authenticated backend request contract', async () => {
    let request;
    const api = createApiClient({
      session: makeSession('staff-token'),
      fetchImpl: async (url, options) => {
        request = { url, options };
        return jsonResponse({
          reference: 'BK123456',
          eventId: 'event-1',
          status: 'checked_in',
          checkedInAt: '2027-01-15T12:00:00.000Z',
        });
      },
    });

    const result = await api.checkIn('event-1', 'signed-ticket-token');
    assert.equal(request.url, '/api/checkin');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers.Authorization, 'Bearer staff-token');
    assert.deepEqual(JSON.parse(request.options.body), {
      eventId: 'event-1',
      token: 'signed-ticket-token',
    });
    assert.equal(result.status, 'checked_in');
  });

  it('derives only a display countdown from createdAt and sends paymentToken unchanged', async () => {
    const calls = [];
    const api = createApiClient({
      session: makeSession('attendee-token'),
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        if (url === '/api/bookings') {
          return jsonResponse({
            reference: 'BK123',
            eventId: 'event-1',
            tierId: 'tier-1',
            quantity: 2,
            amountCents: 500_000,
            status: 'pending',
            createdAt: '2026-12-05T00:00:00.000Z',
          });
        }
        return jsonResponse({ reference: 'BK123', amountCents: 500_000, status: 'paid' });
      },
    });

    const booking = await api.createBooking({ tierId: 'tier-1', quantity: 2 });
    assert.equal(booking.amountCents, 500_000);
    assert.equal(booking.holdUntil, '2026-12-05T00:15:00.000Z');
    assert.equal(calls[0].url, '/api/bookings');
    assert.equal(calls[0].options.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].options.body), { tierId: 'tier-1', quantity: 2 });
    await api.pay(booking.reference, 'tok_success');
    assert.equal(calls[1].url, '/api/bookings/BK123/pay');
    assert.deepEqual(JSON.parse(calls[1].options.body), { paymentToken: 'tok_success' });
  });

  it('sends waitlist join, leave, list, accept and decline through authenticated API routes', async () => {
    const calls = [];
    const api = createApiClient({
      session: makeSession('attendee-token'),
      fetchImpl: async (url, options) => {
        calls.push([options.method, url, options.body ? JSON.parse(options.body) : undefined]);
        return jsonResponse({});
      },
    });
    await api.joinWaitlist('tier/1', 2);
    await api.leaveWaitlist('entry/1');
    await api.listWaitlist();
    await api.acceptWaitlistOffer('offer/1');
    await api.declineWaitlistOffer('offer/1');
    assert.deepEqual(calls, [
      ['POST', '/api/tiers/tier%2F1/waitlist', { quantity: 2 }],
      ['DELETE', '/api/waitlist/entry%2F1', undefined],
      ['GET', '/api/waitlist', undefined],
      ['POST', '/api/offers/offer%2F1/accept', undefined],
      ['POST', '/api/offers/offer%2F1/decline', undefined],
    ]);
  });

  it('uses the cancellation preview, cancellation and organizer reservations contracts', async () => {
    const calls = [];
    const api = createApiClient({
      session: makeSession('signed-token'),
      fetchImpl: async (url, options) => {
        calls.push([options.method, url, options.headers.Authorization]);
        return jsonResponse({ bookings: [] });
      },
    });

    await api.previewCancellation('BK/1');
    await api.cancelBooking('BK/1');
    await api.listMyReservations();

    assert.deepEqual(calls, [
      ['GET', '/api/bookings/BK%2F1/cancellation-preview', 'Bearer signed-token'],
      ['POST', '/api/bookings/BK%2F1/cancel', 'Bearer signed-token'],
      ['GET', '/api/my/reservations', 'Bearer signed-token'],
    ]);
  });

  it('sends the previewed refund amount only as an expected value for confirmation', async () => {
    let request;
    const api = createApiClient({
      session: makeSession('signed-token'),
      fetchImpl: async (url, options) => {
        request = { url, options };
        return jsonResponse({});
      },
    });

    await api.cancelBooking('BK/1', 1250);
    assert.equal(request.url, '/api/bookings/BK%2F1/cancel');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(request.options.body), { expectedRefundAmountCents: 1250 });
  });

  it('preserves pending payment after a decline and permits the existing success token retry', async () => {
    const calls = [];
    const api = createApiClient({
      session: makeSession('attendee-token'),
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        if (options.body === JSON.stringify({ paymentToken: 'tok_declined' })) {
          return jsonResponse({ error: { code: 'PAYMENT_DECLINED', message: 'Declined.' } }, 402);
        }
        return jsonResponse({
          reference: 'BK123',
          amountCents: 125_050,
          status: 'paid',
          paidAt: '2027-01-02T18:00:00.000Z',
        });
      },
    });

    await assert.rejects(
      api.pay('BK123', 'tok_declined'),
      (error) => error.status === 402 && error.code === 'PAYMENT_DECLINED',
    );
    const paid = await api.pay('BK123', 'tok_success');
    assert.equal(paid.status, 'paid');
    assert.equal(paid.reference, 'BK123');
    assert.deepEqual(
      calls.map(({ url, options }) => [url, options.method, JSON.parse(options.body)]),
      [
        ['/api/bookings/BK123/pay', 'POST', { paymentToken: 'tok_declined' }],
        ['/api/bookings/BK123/pay', 'POST', { paymentToken: 'tok_success' }],
      ],
    );
  });

  it('preserves backend status and code, and handles network and malformed responses', async () => {
    const apiErrorClient = createApiClient({
      session: makeSession('token'),
      fetchImpl: async () => jsonResponse({ error: { code: 'SOLD_OUT', message: 'No seats remain.' } }, 409),
    });
    await assert.rejects(
      apiErrorClient.createBooking({ tierId: 'tier-1', quantity: 1 }),
      (error) => error instanceof ApiError
        && error.status === 409
        && error.code === 'SOLD_OUT'
        && error.message === 'No seats remain.',
    );

    const networkFailureClient = createApiClient({
      fetchImpl: async () => {
        throw new Error('private underlying transport detail');
      },
    });
    await assert.rejects(
      networkFailureClient.listEvents(),
      (error) => error.status === 0 && error.code === 'NETWORK_ERROR',
    );

    const malformedClient = createApiClient({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }),
    });
    await assert.rejects(
      malformedClient.listEvents(),
      (error) => error.status === 200 && error.code === 'INVALID_RESPONSE',
    );
  });

  it('clears rejected credentials after an authenticated 401', async () => {
    const session = makeSession('expired-token');
    const api = createApiClient({
      session,
      fetchImpl: async () => jsonResponse(
        { error: { code: 'UNAUTHENTICATED', message: 'Log in again.' } },
        401,
      ),
    });

    await assert.rejects(api.listBookings(), (error) => error.status === 401);
    assert.equal(session.getToken(), null);
  });

  it('does not use frontend role information to authorize organizer-only requests', async () => {
    const calls = [];
    const api = createApiClient({
      session: makeSession('attendee-token'),
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return jsonResponse(
          { error: { code: 'FORBIDDEN', message: 'Only organizer accounts can do that.' } },
          403,
        );
      },
    });

    await assert.rejects(
      api.createEvent({ title: 'Event', city: 'Lagos', startsAt: '2027-01-01T00:00:00Z' }),
      (error) => error.status === 403 && error.code === 'FORBIDDEN',
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/events');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer attendee-token');
  });
});

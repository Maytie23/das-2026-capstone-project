// API-level tests: start the real server on a free port and talk to it with fetch.
// One test (or more) for every acceptance criterion of S02 to S07.
// Build 5: the whole suite runs twice, once per repository, so SQLite must
// behave exactly like the in-memory version.

import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketingServer } from '../src/server.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { signToken } from '../src/lib/token.js';

const ORGANIZER = 'org-1';
const SECOND_ORGANIZER = 'org-2';
const ADA = 'ada';
const BAYO = 'bayo';

const SECRET = 'test-secret-test-secret';
const TICKET_SECRET = 'api-test-ticket-signing-secret-0001';
let tokenNow = Date.now;
// Every name in these tests becomes a user with a signed token. Names starting
// with "org" are organizers, the rest are attendees.
const tokenFor = (user) => signToken(
  { sub: user, role: user.startsWith('org') ? 'organizer' : 'attendee' },
  SECRET,
  { now: tokenNow },
);

const REPOSITORIES = { memory: createMemoryRepository, sqlite: createSqliteRepository };

async function createSeededRepository(makeRepository) {
  const repository = makeRepository();
  for (const [id, role] of [
    [ORGANIZER, 'organizer'],
    [SECOND_ORGANIZER, 'organizer'],
    [ADA, 'attendee'],
    [BAYO, 'attendee'],
  ]) {
    await repository.insertUser({
      id,
      name: id,
      email: `${id}@example.com`,
      role,
      passwordHash: 'test-password-hash',
    });
  }
  return repository;
}

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`REST API (${name} repository)`, () => {
    let server;
    let baseUrl;
    let gateway;
    let repository;

    // A fresh server for every test, so no test depends on another.
    beforeEach(async () => {
      tokenNow = Date.now;
      if (server) await new Promise((resolve) => server.close(resolve));
      repository?.close?.();
      gateway = createMockPaymentGateway();
      repository = await createSeededRepository(makeRepository);
      server = createTicketingServer({
        repository,
        paymentGateway: gateway,
        authSecret: SECRET,
        ticketSigningSecret: TICKET_SECRET,
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
      repository?.close?.();
    });

    async function call(method, path, { user, body, includeHeaders = false } = {}) {
      const headers = {};
      if (user) headers.authorization = `Bearer ${tokenFor(user)}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const result = { status: response.status, body: await response.json() };
      if (includeHeaders) result.headers = response.headers;
      return result;
    }

    const assertError = (result, status, code) => {
      assert.equal(result.status, status);
      // Every error has exactly the same shape.
      assert.deepEqual(Object.keys(result.body), ['error']);
      assert.deepEqual(Object.keys(result.body.error), ['code', 'message']);
      assert.equal(result.body.error.code, code);
    };

    async function createEvent(overrides = {}) {
      const result = await call('POST', '/api/events', {
        user: ORGANIZER,
        body: { title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Landmark Centre', startsAt: '2026-12-05T17:00:00Z', ...overrides },
      });
      assert.equal(result.status, 201);
      return result.body;
    }

    async function addTier(eventId, tier = {}) {
      const result = await call('POST', `/api/events/${eventId}/tiers`, {
        user: ORGANIZER,
        body: { name: 'General', priceCents: 500000, capacity: 100, ...tier },
      });
      assert.equal(result.status, 201);
      return result.body;
    }

    async function publishedEventWithTier(tier, event) {
      const created = await createEvent(event);
      const added = await addTier(created.id, tier);
      assert.equal((await call('POST', `/api/events/${created.id}/publish`, { user: ORGANIZER })).status, 200);
      return { event: created, tier: added };
    }

    async function book(user, tierId, quantity) {
      return call('POST', '/api/bookings', { user, body: { tierId, quantity } });
    }

    const pay = (user, reference, paymentToken = 'tok_success') =>
      call('POST', `/api/bookings/${reference}/pay`, { user, body: { paymentToken } });

    describe('S02 create an event', () => {
      it('saves a draft with a new id that is not on the public list', async () => {
        const event = await createEvent();
        assert.equal(event.status, 'draft');
        assert.match(event.id, /^[0-9a-f-]{36}$/);
        assert.equal(event.organizerId, ORGANIZER);
        const list = await call('GET', '/api/events');
        assert.deepEqual(list.body.events, []);
      });

      for (const [label, body] of [
        ['a missing title', { title: '' }],
        ['a missing city', { city: undefined }],
        ['a date that is not a real date', { startsAt: 'not-a-date' }],
      ]) {
        it(`rejects ${label} with VALIDATION and saves nothing`, async () => {
          const result = await call('POST', '/api/events', {
            user: ORGANIZER,
            body: { title: 'T', city: 'Lagos', startsAt: '2026-12-05', ...body },
          });
          assertError(result, 400, 'VALIDATION');
          // Prove nothing was saved: a valid event can be created and is the only one.
          const event = await createEvent();
          await addTier(event.id);
          await call('POST', `/api/events/${event.id}/publish`, { user: ORGANIZER });
          assert.equal((await call('GET', '/api/events')).body.events.length, 1);
        });
      }

      it('requires a login token', async () => {
        const result = await call('POST', '/api/events', { body: { title: 'T', city: 'Lagos', startsAt: '2026-12-05' } });
        assertError(result, 401, 'UNAUTHENTICATED');
      });

      it('rejects a body that is not a JSON object', async () => {
        assertError(await call('POST', '/api/events', { user: ORGANIZER, body: [1, 2] }), 400, 'VALIDATION');
        assertError(await call('POST', '/api/events', { user: ORGANIZER }), 400, 'VALIDATION');
      });
    });

    describe('S03 add ticket tiers', () => {
      it('saves a tier with 0 sold and every seat left', async () => {
        const event = await createEvent();
        const tier = await addTier(event.id, { name: 'General', priceCents: 500000, capacity: 100 });
        assert.equal(tier.sold, 0);
        assert.equal(tier.seatsLeft, 100);
        assert.equal(tier.priceCents, 500000);
      });

      it('rejects a price that is not a whole number, or a capacity below 1', async () => {
        const event = await createEvent();
        for (const body of [
          { name: 'VIP', priceCents: 199.99, capacity: 5 },
          { name: 'VIP', priceCents: '500', capacity: 5 },
          { name: 'VIP', priceCents: 500, capacity: 0 },
        ]) {
          assertError(await call('POST', `/api/events/${event.id}/tiers`, { user: ORGANIZER, body }), 400, 'VALIDATION');
        }
      });

      it('rejects an event id that does not exist with NOT_FOUND', async () => {
        const result = await call('POST', '/api/events/no-such-event/tiers', {
          user: ORGANIZER,
          body: { name: 'General', priceCents: 100, capacity: 1 },
        });
        assertError(result, 404, 'NOT_FOUND');
      });

      it('only lets the organizer of the event add tiers', async () => {
        const event = await createEvent();
        const result = await call('POST', `/api/events/${event.id}/tiers`, {
          user: ADA,
          body: { name: 'General', priceCents: 100, capacity: 1 },
        });
        assertError(result, 403, 'FORBIDDEN');
      });
    });

    describe('S04 publish and unpublish', () => {
      it('publishing puts the event on the public list, unpublishing takes it off', async () => {
        const { event } = await publishedEventWithTier();
        assert.deepEqual((await call('GET', '/api/events')).body.events.map((e) => e.id), [event.id]);

        const result = await call('POST', `/api/events/${event.id}/unpublish`, { user: ORGANIZER });
        assert.equal(result.body.status, 'draft');
        assert.deepEqual((await call('GET', '/api/events')).body.events, []);
      });

      it('rejects another organizer unpublishing the event without changing bookings or inventory', async () => {
        const { event, tier } = await publishedEventWithTier({ capacity: 3 });
        const booking = await book(ADA, tier.id, 1);
        assert.equal(booking.status, 201);

        assertError(
          await call('POST', `/api/events/${event.id}/unpublish`, { user: 'org-2' }),
          403,
          'FORBIDDEN',
        );

        const publicEvent = await call('GET', `/api/events/${event.id}`);
        assert.equal(publicEvent.status, 200);
        assert.equal(publicEvent.body.status, 'published');
        assert.equal(publicEvent.body.tiers[0].sold, 1);
        assert.equal(publicEvent.body.tiers[0].seatsLeft, 2);
        const storedBooking = await call('GET', `/api/bookings/${booking.body.reference}`, { user: ADA });
        assert.equal(storedBooking.status, 200);
        assert.equal(storedBooking.body.status, 'pending');
      });

      it('returns NOT_FOUND when unpublishing a missing event', async () => {
        assertError(
          await call('POST', '/api/events/no-such-event/unpublish', { user: ORGANIZER }),
          404,
          'NOT_FOUND',
        );
      });

      it('cannot publish an event with no tiers', async () => {
        const event = await createEvent();
        assertError(await call('POST', `/api/events/${event.id}/publish`, { user: ORGANIZER }), 409, 'INVALID_STATE');
      });

      it('only the organizer can publish', async () => {
        const event = await createEvent();
        await addTier(event.id);
        assertError(await call('POST', `/api/events/${event.id}/publish`, { user: ADA }), 403, 'FORBIDDEN');
      });

      it('hides a draft from everyone except its organizer', async () => {
        const event = await createEvent();
        assertError(await call('GET', `/api/events/${event.id}`, { user: ADA }), 404, 'NOT_FOUND');
        assert.equal((await call('GET', `/api/events/${event.id}`, { user: ORGANIZER })).status, 200);
      });
    });

    describe('S05 search, filter and sort', () => {
      beforeEach(async () => {
        await publishedEventWithTier({ priceCents: 300000 }, { title: 'Lagos Tech Meetup', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
        await publishedEventWithTier({ priceCents: 100000 }, { title: 'Abuja Jazz Night', city: 'Abuja', startsAt: '2026-12-05T19:00:00Z' });
        await publishedEventWithTier({ priceCents: 900000 }, { title: 'Lagos Art Fair', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
      });

      const titles = (result) => result.body.events.map((event) => event.title);

      it('searches by text, ignoring case', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?q=JAZZ')), ['Abuja Jazz Night']);
      });

      it('filters by city, ignoring case', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?city=lagos&sort=date')), ['Lagos Art Fair', 'Lagos Tech Meetup']);
      });

      it('filters by maximum price and sorts cheapest first', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?maxPriceCents=500000&sort=price')), [
          'Abuja Jazz Night',
          'Lagos Tech Meetup',
        ]);
      });

      it('sorts by date, with same-time events in title order', async () => {
        assert.deepEqual(titles(await call('GET', '/api/events?sort=date')), [
          'Lagos Art Fair',
          'Lagos Tech Meetup',
          'Abuja Jazz Night',
        ]);
      });

      it('includes the whole day when filtering up to a date', async () => {
        assert.equal(titles(await call('GET', '/api/events?to=2026-12-05')).length, 3);
        assert.equal(titles(await call('GET', '/api/events?to=2026-12-04')).length, 0);
      });

      it('returns total, limit and offset beside the events', async () => {
        const { body } = await call('GET', '/api/events?sort=date');
        assert.equal(body.total, 3);
        assert.equal(body.limit, 20);
        assert.equal(body.offset, 0);
      });

      it('pages through the results without repeating or skipping any', async () => {
        const first = await call('GET', '/api/events?sort=date&limit=2');
        assert.deepEqual(titles(first), ['Lagos Art Fair', 'Lagos Tech Meetup']);
        assert.equal(first.body.total, 3);
        const second = await call('GET', '/api/events?sort=date&limit=2&offset=2');
        assert.deepEqual(titles(second), ['Abuja Jazz Night']);
        assert.equal(second.body.total, 3);
        assert.deepEqual(titles(await call('GET', '/api/events?sort=date&limit=2&offset=10')), []);
      });

      it('caps the page size at 100', async () => {
        assert.equal((await call('GET', '/api/events?limit=5000')).body.limit, 100);
      });

      it('accepts boolean availability filters and rejects malformed values', async () => {
        const { tier } = await publishedEventWithTier(
          { capacity: 1 },
          { title: 'Sold Out Event', city: 'Lagos', startsAt: '2026-12-06T17:00:00Z' },
        );
        await book(ADA, tier.id, 1);

        const availableTrue = await call('GET', '/api/events?onlyAvailable=true');
        const availableOne = await call('GET', '/api/events?onlyAvailable=1');
        const availableFalse = await call('GET', '/api/events?onlyAvailable=false');
        const availableZero = await call('GET', '/api/events?onlyAvailable=0');
        assert.ok(!titles(availableTrue).includes('Sold Out Event'));
        assert.ok(titles(availableFalse).includes('Sold Out Event'));
        assert.deepEqual(titles(availableOne), titles(availableTrue));
        assert.deepEqual(titles(availableZero), titles(availableFalse));
        assertError(await call('GET', '/api/events?onlyAvailable=maybe'), 400, 'VALIDATION');
        assertError(await call('GET', '/api/events?onlyAvailable='), 400, 'VALIDATION');
      });

      for (const query of ['limit=0', 'limit=-1', 'limit=abc', 'limit=2.5', 'offset=-1', 'offset=x']) {
        it(`rejects ${query} with VALIDATION`, async () => {
          assertError(await call('GET', `/api/events?${query}`), 400, 'VALIDATION');
        });
      }

      for (const query of [
        'from=yesterday',
        'maxPriceCents=12.5',
        'maxPriceCents=abc',
        'maxPriceCents=',
        'sort=random',
        'sort=',
        'limit=',
        'offset=',
      ]) {
        it(`rejects ${query} with VALIDATION`, async () => {
          assertError(await call('GET', `/api/events?${query}`), 400, 'VALIDATION');
        });
      }

      it('rejects unsupported query parameters with VALIDATION', async () => {
        assertError(await call('GET', '/api/events?unknownFilter=value'), 400, 'VALIDATION');
      });
    });

    describe('S06 book tickets', () => {
      it('creates a pending booking priced in whole cents and reduces the seats left', async () => {
        const { event, tier } = await publishedEventWithTier({ priceCents: 2500, capacity: 3 });
        const result = await book(ADA, tier.id, 2);
        assert.equal(result.status, 201);
        assert.equal(result.body.status, 'pending');
        assert.equal(result.body.quantity, 2);
        assert.equal(result.body.amountCents, 5000);
        assert.match(result.body.reference, /^[A-Z2-9]{8}$/);
        assert.equal('userId' in result.body, false);

        const view = await call('GET', `/api/events/${event.id}`);
        assert.equal(view.body.tiers[0].seatsLeft, 1);
      });

      it('rejects booking more seats than are left with SOLD_OUT and changes nothing', async () => {
        const { event, tier } = await publishedEventWithTier({ capacity: 3 });
        await book(ADA, tier.id, 2);
        assertError(await book(BAYO, tier.id, 2), 409, 'SOLD_OUT');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 1);
      });

      for (const quantity of [0, -1, 1.5, 11, '2']) {
        it(`rejects quantity ${JSON.stringify(quantity)} with VALIDATION`, async () => {
          const { tier } = await publishedEventWithTier();
          assertError(await book(ADA, tier.id, quantity), 400, 'VALIDATION');
        });
      }

      it('rejects an unknown tier with NOT_FOUND and a draft event with INVALID_STATE', async () => {
        assertError(await book(ADA, 'no-such-tier', 1), 404, 'NOT_FOUND');
        const draft = await createEvent();
        const tier = await addTier(draft.id);
        assertError(await book(ADA, tier.id, 1), 409, 'INVALID_STATE');
      });
    });

    describe('S07 pay for a booking (mock payment)', () => {
      async function pendingBooking() {
        const { tier } = await publishedEventWithTier({ priceCents: 2500, capacity: 5 });
        return (await book(ADA, tier.id, 2)).body;
      }

      it('a valid mock card makes the booking paid and shows the reference', async () => {
        const booking = await pendingBooking();
        const result = await pay(ADA, booking.reference);
        assert.equal(result.status, 200);
        assert.equal(result.body.status, 'paid');
        assert.equal(result.body.reference, booking.reference);
        assert.equal(gateway.chargeCount, 1);
      });

      it('a declined card returns PAYMENT_DECLINED, the booking stays pending, and a retry works', async () => {
        const booking = await pendingBooking();
        assertError(await pay(ADA, booking.reference, 'tok_declined'), 402, 'PAYMENT_DECLINED');
        assert.equal((await call('GET', `/api/bookings/${booking.reference}`, { user: ADA })).body.status, 'pending');
        assert.equal(gateway.chargeCount, 0);
        assert.equal((await pay(ADA, booking.reference)).body.status, 'paid');
      });

      it('paying a cancelled booking is rejected with INVALID_TRANSITION', async () => {
        const booking = await pendingBooking();
        assert.equal((await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ADA })).status, 200);
        assertError(await pay(ADA, booking.reference), 409, 'INVALID_TRANSITION');
        assert.equal(gateway.chargeCount, 0);
      });

      it('paying twice is rejected and the card is charged only once', async () => {
        const booking = await pendingBooking();
        await pay(ADA, booking.reference);
        assertError(await pay(ADA, booking.reference), 409, 'INVALID_TRANSITION');
        assert.equal(gateway.chargeCount, 1);
      });

      it('rejects payment at the exact unpaid hold boundary with BOOKING_EXPIRED', async () => {
        let clock = new Date('2026-12-07T12:00:00.000Z');
        await new Promise((resolve) => server.close(resolve));
        repository.close?.();
        gateway = createMockPaymentGateway();
        repository = await createSeededRepository(makeRepository);
        server = createTicketingServer({
          repository,
          paymentGateway: gateway,
          authSecret: SECRET,
          ticketSigningSecret: TICKET_SECRET,
          now: () => new Date(clock),
        });
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;

        const booking = await pendingBooking();
        clock = new Date(Date.parse(booking.createdAt) + 15 * 60 * 1000);
        assertError(await pay(ADA, booking.reference), 409, 'BOOKING_EXPIRED');
        assert.equal(gateway.chargeCount, 0);
      });

      it('two pay requests at the same moment still charge only once', async () => {
        const slowGateway = createMockPaymentGateway({ delayMs: 20 });
        await new Promise((resolve) => server.close(resolve));
        repository.close?.();
        repository = await createSeededRepository(makeRepository);
        server = createTicketingServer({
          repository,
          paymentGateway: slowGateway,
          authSecret: SECRET,
          ticketSigningSecret: TICKET_SECRET,
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        baseUrl = `http://127.0.0.1:${server.address().port}`;

        const booking = await pendingBooking();
        const results = await Promise.all([pay(ADA, booking.reference), pay(ADA, booking.reference)]);
        assert.ok(results.every((result) => result.status === 200 || result.status === 409));
        assert.equal(slowGateway.chargeCount, 1);
      });

      it('only the person who made the booking can pay for it', async () => {
        const booking = await pendingBooking();
        assertError(await pay(BAYO, booking.reference), 403, 'FORBIDDEN');
        assertError(await pay(undefined, booking.reference), 401, 'UNAUTHENTICATED');
      });

      it('requires a payment token and an existing booking', async () => {
        const booking = await pendingBooking();
        assertError(await call('POST', `/api/bookings/${booking.reference}/pay`, { user: ADA, body: {} }), 400, 'VALIDATION');
        assertError(await pay(ADA, 'NOPE2345'), 404, 'NOT_FOUND');
      });
    });

    describe('Stage 3 signed ticket tokens', () => {
      it('returns a minimal signed token only to the owner of a paid booking', async () => {
        const startsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
        const { tier } = await publishedEventWithTier({}, { startsAt });
        const booking = (await book(ADA, tier.id, 1)).body;

        assertError(
          await call('GET', `/api/bookings/${booking.reference}/ticket-token`, { user: ADA }),
          409,
          'INVALID_STATE',
        );
        await pay(ADA, booking.reference);

        const result = await call('GET', `/api/bookings/${booking.reference}/ticket-token`, {
          user: ADA,
          includeHeaders: true,
        });
        assert.equal(result.status, 200);
        assert.equal(result.headers.get('cache-control'), 'no-store');
        assert.deepEqual(Object.keys(result.body), ['token']);
        const [payload, signature] = result.body.token.split('.');
        assert.ok(signature);
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        assert.deepEqual(Object.keys(claims), ['reference', 'issuedAt']);
        assert.equal(claims.reference, booking.reference);
        assert.ok(Number.isSafeInteger(claims.issuedAt));
        assertError(
          await call('GET', `/api/bookings/${booking.reference}/ticket-token`, { user: BAYO }),
          403,
          'FORBIDDEN',
        );
        assertError(await call('GET', `/api/bookings/${booking.reference}/ticket-token`), 401, 'UNAUTHENTICATED');
      });

      it('does not issue ticket tokens after a paid booking is cancelled', async () => {
        const startsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
        const { tier } = await publishedEventWithTier({}, { startsAt });
        const booking = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, booking.reference);
        assert.equal((await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ADA })).status, 200);
        assertError(
          await call('GET', `/api/bookings/${booking.reference}/ticket-token`, { user: ADA }),
          409,
          'INVALID_STATE',
        );
      });
    });

    describe('cancel an unpaid booking', () => {
      it('cancels a pending booking and frees its seats', async () => {
        const { event, tier } = await publishedEventWithTier({ capacity: 3 });
        const booking = (await book(ADA, tier.id, 3)).body;
        const result = await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ADA });
        assert.equal(result.body.status, 'cancelled');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 3);
      });

      it('refunds a paid booking and rejects cancelling a pending booking twice', async () => {
        const startsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
        const { event, tier } = await publishedEventWithTier(
          { capacity: 3 },
          { startsAt },
        );
        const paid = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, paid.reference);
        const refund = await call('POST', `/api/bookings/${paid.reference}/cancel`, { user: ADA });
        assert.equal(refund.status, 200);
        assert.equal(refund.body.status, 'refunded');
        assert.equal(refund.body.refundAmountCents, 500000);
        assert.ok(refund.body.refundedAt);

        const pending = (await book(ADA, tier.id, 1)).body;
        await call('POST', `/api/bookings/${pending.reference}/cancel`, { user: ADA });
        assertError(await call('POST', `/api/bookings/${pending.reference}/cancel`, { user: ADA }), 409, 'INVALID_TRANSITION');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 3);
      });

      it("refuses to cancel someone else's booking", async () => {
        const startsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
        const { event, tier } = await publishedEventWithTier({}, { startsAt });
        const booking = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, booking.reference);
        assertError(await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: BAYO }), 403, 'FORBIDDEN');
        assertError(await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ORGANIZER }), 403, 'FORBIDDEN');
        assertError(await call('POST', `/api/bookings/${booking.reference}/cancel`), 401, 'UNAUTHENTICATED');
        assert.equal((await call('GET', `/api/bookings/${booking.reference}`, { user: ADA })).body.status, 'paid');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 99);
        assert.equal(gateway.refundCount, 0);
      });

      it('keeps a failed refund retryable without changing status or inventory', async () => {
        const startsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
        const { event, tier } = await publishedEventWithTier({ capacity: 1 }, { startsAt });
        const booking = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, booking.reference);
        gateway.failNextRefund();

        assertError(
          await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ADA }),
          502,
          'REFUND_FAILED',
        );
        assert.equal((await call('GET', `/api/bookings/${booking.reference}`, { user: ADA })).body.status, 'paid');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);

        const retry = await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: ADA });
        assert.equal(retry.status, 200);
        assert.equal(retry.body.status, 'refunded');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 1);
        assert.equal(gateway.refundCount, 1);
      });
    });

    describe('Stage 5 cancellation preview and organizer reservations', () => {
      async function restartWithClock(clock) {
        tokenNow = () => clock.value;
        await new Promise((resolve) => server.close(resolve));
        repository.close?.();
        gateway = createMockPaymentGateway();
        repository = await createSeededRepository(makeRepository);
        server = createTicketingServer({
          repository,
          paymentGateway: gateway,
          authSecret: SECRET,
          ticketSigningSecret: TICKET_SECRET,
          now: () => new Date(clock.value),
        });
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
      }

      it('previews server-calculated refund amounts at every policy boundary without mutation', async () => {
        const eventStart = Date.parse('2027-01-20T12:00:00.000Z');
        const clock = { value: eventStart - 10 * 24 * 60 * 60 * 1000 };
        await restartWithClock(clock);

        const { event, tier } = await publishedEventWithTier(
          { priceCents: 101, capacity: 2 },
          { startsAt: new Date(eventStart).toISOString() },
        );
        const paid = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, paid.reference);

        const boundaries = [
          [7 * 24 * 60 * 60 * 1000, 101],
          [6 * 24 * 60 * 60 * 1000 + 23 * 60 * 60 * 1000, 50],
          [2 * 24 * 60 * 60 * 1000, 50],
          [2 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000, 0],
        ];
        for (const [timeUntilEvent, expectedRefund] of boundaries) {
          clock.value = eventStart - timeUntilEvent;
          const preview = await call(
            'GET',
            `/api/bookings/${paid.reference}/cancellation-preview`,
            { user: ADA },
          );
          assert.equal(preview.status, 200);
          assert.deepEqual(preview.body, {
            reference: paid.reference,
            status: 'paid',
            refundAmountCents: expectedRefund,
          });
          assert.equal((await call('GET', `/api/bookings/${paid.reference}`, { user: ADA })).body.status, 'paid');
          assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 1);
          assert.equal(gateway.refundCount, 0);
        }

        const pending = (await book(ADA, tier.id, 1)).body;
        const beforePendingPreview = await call('GET', `/api/events/${event.id}`);
        const pendingPreview = await call(
          'GET',
          `/api/bookings/${pending.reference}/cancellation-preview`,
          { user: ADA },
        );
        assert.deepEqual(pendingPreview.body, {
          reference: pending.reference,
          status: 'pending',
          refundAmountCents: 0,
        });
        assert.equal((await call('GET', `/api/bookings/${pending.reference}`, { user: ADA })).body.status, 'pending');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, beforePendingPreview.body.tiers[0].seatsLeft);
        assert.equal(gateway.refundCount, 0);
      });

      it('requires renewed confirmation when confirmation crosses either refund boundary', async () => {
        const eventStart = Date.parse('2027-01-20T12:00:00.000Z');
        const boundaries = [
          { offset: 7 * 24 * 60 * 60 * 1000, previewAmount: 101, updatedAmount: 50 },
          { offset: 2 * 24 * 60 * 60 * 1000, previewAmount: 50, updatedAmount: 0 },
        ];

        for (const boundary of boundaries) {
          const clock = { value: eventStart - boundary.offset };
          await restartWithClock(clock);
          const { event, tier } = await publishedEventWithTier(
            { priceCents: 101, capacity: 1 },
            { startsAt: new Date(eventStart).toISOString() },
          );
          const booking = (await book(ADA, tier.id, 1)).body;
          await pay(ADA, booking.reference);

          const preview = await call(
            'GET',
            `/api/bookings/${booking.reference}/cancellation-preview`,
            { user: ADA },
          );
          assert.equal(preview.body.refundAmountCents, boundary.previewAmount);

          clock.value += 1;
          const staleConfirmation = await call(
            'POST',
            `/api/bookings/${booking.reference}/cancel`,
            { user: ADA, body: { expectedRefundAmountCents: preview.body.refundAmountCents } },
          );
          assert.equal(staleConfirmation.status, 409);
          assert.equal(staleConfirmation.body.error.code, 'REFUND_AMOUNT_CHANGED');
          assert.equal(staleConfirmation.body.error.refundAmountCents, boundary.updatedAmount);
          const unchangedBooking = await call('GET', `/api/bookings/${booking.reference}`, { user: ADA });
          assert.equal(unchangedBooking.body.status, 'paid');
          assert.ok(unchangedBooking.body.refundAmountCents == null);
          assert.ok(unchangedBooking.body.refundedAt == null);
          assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);
          assert.equal(gateway.refundCount, 0);

          const confirmed = await call(
            'POST',
            `/api/bookings/${booking.reference}/cancel`,
            { user: ADA, body: { expectedRefundAmountCents: boundary.updatedAmount } },
          );
          assert.equal(confirmed.status, 200);
          assert.equal(confirmed.body.refundAmountCents, boundary.updatedAmount);
          assert.equal(confirmed.body.status, boundary.updatedAmount > 0 ? 'refunded' : 'cancelled');
          assert.ok(confirmed.body.refundedAt);
          assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 1);
          assert.equal(gateway.refundCount, boundary.updatedAmount > 0 ? 1 : 0);
        }
      });

      it('enforces preview ownership, event-start and expired-booking errors', async () => {
        const eventStart = Date.parse('2027-01-20T12:00:00.000Z');
        const clock = { value: eventStart - 10 * 24 * 60 * 60 * 1000 };
        await restartWithClock(clock);
        const { tier } = await publishedEventWithTier(
          { priceCents: 101, capacity: 2 },
          { startsAt: new Date(eventStart).toISOString() },
        );
        const booking = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, booking.reference);
        const unpaid = (await book(ADA, tier.id, 1)).body;

        assertError(
          await call('GET', `/api/bookings/${booking.reference}/cancellation-preview`, { user: BAYO }),
          403,
          'FORBIDDEN',
        );
        assertError(
          await call('GET', `/api/bookings/${booking.reference}/cancellation-preview`),
          401,
          'UNAUTHENTICATED',
        );
        clock.value += 15 * 60 * 1000;
        assertError(
          await call('GET', `/api/bookings/${unpaid.reference}/cancellation-preview`, { user: ADA }),
          409,
          'BOOKING_EXPIRED',
        );
        clock.value = eventStart;
        assertError(
          await call('GET', `/api/bookings/${booking.reference}/cancellation-preview`, { user: ADA }),
          409,
          'EVENT_STARTED',
        );
        assert.equal(gateway.refundCount, 0);
      });

      it('lists only reservations for the authenticated organizer and omits internal booking fields', async () => {
        const startsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
        const { event, tier } = await publishedEventWithTier(
          { priceCents: 2500, capacity: 2 },
          { startsAt },
        );
        const ownBooking = (await book(ADA, tier.id, 1)).body;
        await pay(ADA, ownBooking.reference);

        const otherEvent = (await call('POST', '/api/events', {
          user: SECOND_ORGANIZER,
          body: {
            title: 'Other Organizer Event',
            city: 'Abuja',
            venue: 'Other Hall',
            startsAt,
          },
        })).body;
        const otherTier = (await call('POST', `/api/events/${otherEvent.id}/tiers`, {
          user: SECOND_ORGANIZER,
          body: { name: 'Other Tier', priceCents: 500, capacity: 1 },
        })).body;
        await call('POST', `/api/events/${otherEvent.id}/publish`, { user: SECOND_ORGANIZER });
        await book(BAYO, otherTier.id, 1);

        const result = await call('GET', '/api/my/reservations', { user: ORGANIZER });
        assert.equal(result.status, 200);
        assert.equal(result.body.bookings.length, 1);
        assert.equal(result.body.bookings[0].reference, ownBooking.reference);
        assert.equal(result.body.bookings[0].event.title, event.title);
        assert.equal(result.body.bookings[0].tierName, 'General');
        assert.equal(result.body.bookings[0].quantity, 1);
        assert.equal(result.body.bookings[0].amountCents, 2500);
        assert.equal(result.body.bookings[0].status, 'paid');
        assert.equal(typeof result.body.bookings[0].createdAt, 'string');
        assert.equal(typeof result.body.bookings[0].paidAt, 'string');
        for (const field of ['id', 'userId', 'chargeId', 'paymentAttemptId', 'refundGatewayRefundId']) {
          assert.equal(field in result.body.bookings[0], false);
        }
        assertError(await call('GET', '/api/my/reservations', { user: ADA }), 403, 'FORBIDDEN');
        assertError(await call('GET', '/api/my/reservations'), 401, 'UNAUTHENTICATED');
      });

      it('returns an empty organizer reservations list', async () => {
        const result = await call('GET', '/api/my/reservations', { user: ORGANIZER });
        assert.deepEqual(result, { status: 200, body: { bookings: [] } });
      });
    });

    describe('S11/S12 waitlist and timed offers', () => {
      it('returns NOT_FOUND for an unknown tier', async () => {
        assertError(
          await call('POST', '/api/tiers/missing-tier/waitlist', {
            user: ADA,
            body: { quantity: 1 },
          }),
          404,
          'NOT_FOUND',
        );
      });
      it('joins a sold-out tier, rejects available and duplicate entries, and lets the owner leave', async () => {
        const { tier } = await publishedEventWithTier({ capacity: 1 });
        const booking = (await book(ADA, tier.id, 1)).body;
        assert.equal(booking.status, 'pending');

        const joined = await call('POST', `/api/tiers/${tier.id}/waitlist`, {
          user: ADA,
          body: { quantity: 1 },
        });
        assert.equal(joined.status, 201);
        assert.equal(joined.body.status, 'waiting');

        assertError(
          await call('POST', `/api/tiers/${tier.id}/waitlist`, {
            user: ADA,
            body: { quantity: 1 },
          }),
          409,
          'ALREADY_ON_WAITLIST',
        );

        const listed = await call('GET', '/api/waitlist', { user: ADA });
        assert.equal(listed.status, 200);
        assert.equal(listed.body.entries.length, 1);
        assert.equal(listed.body.entries[0].id, joined.body.id);

        assertError(
          await call('DELETE', `/api/waitlist/${joined.body.id}`, { user: BAYO }),
          403,
          'FORBIDDEN',
        );
        const left = await call('DELETE', `/api/waitlist/${joined.body.id}`, { user: ADA });
        assert.equal(left.status, 200);
        assert.equal(left.body.status, 'left');
      });

      it('rejects joining when enough inventory is available', async () => {
        const { tier } = await publishedEventWithTier({ capacity: 3 });
        assertError(
          await call('POST', `/api/tiers/${tier.id}/waitlist`, {
            user: ADA,
            body: { quantity: 2 },
          }),
          409,
          'NOT_SOLD_OUT',
        );
      });

      it('lists only the authenticated attendee waitlist and offer records', async () => {
        const { tier } = await publishedEventWithTier({ capacity: 1 });
        await book(ADA, tier.id, 1);
        await call('POST', `/api/tiers/${tier.id}/waitlist`, {
          user: ADA,
          body: { quantity: 1 },
        });
        await call('POST', `/api/tiers/${tier.id}/waitlist`, {
          user: BAYO,
          body: { quantity: 1 },
        }).catch(() => undefined);

        const adaList = await call('GET', '/api/waitlist', { user: ADA });
        const bayoList = await call('GET', '/api/waitlist', { user: BAYO });
        assert.equal(adaList.body.entries.every((entry) => entry.userId === undefined || entry.userId === ADA), true);
        assert.equal(bayoList.body.entries.every((entry) => entry.userId === undefined || entry.userId === BAYO), true);
      });

      it('accepts an active offer as a pending booking without charging and rejects repeat acceptance', async () => {
        const { tier } = await publishedEventWithTier({ capacity: 1 });
        const seller = (await book(ADA, tier.id, 1)).body;
        await call('POST', `/api/tiers/${tier.id}/waitlist`, {
          user: BAYO,
          body: { quantity: 1 },
        });
        await call('POST', `/api/bookings/${seller.reference}/cancel`, { user: ADA });

        const mine = await call('GET', '/api/waitlist', { user: BAYO });
        assert.equal(mine.body.offers.length, 1);
        const offer = mine.body.offers[0];
        assert.equal(offer.status, 'active');

        const accepted = await call('POST', `/api/offers/${offer.id}/accept`, { user: BAYO });
        assert.equal(accepted.status, 200);
        assert.equal(accepted.body.status, 'pending');
        assert.equal(accepted.body.quantity, 1);
        assert.equal(gateway.chargeCount, 0);

        assertError(
          await call('POST', `/api/offers/${offer.id}/accept`, { user: BAYO }),
          409,
          'INVALID_TRANSITION',
        );
      });

      it('declines an active offer and rejects another attendee acceptance', async () => {
        const { tier } = await publishedEventWithTier({ capacity: 1 });
        const seller = (await book(ADA, tier.id, 1)).body;
        await call('POST', `/api/tiers/${tier.id}/waitlist`, {
          user: BAYO,
          body: { quantity: 1 },
        });
        await call('POST', `/api/bookings/${seller.reference}/cancel`, { user: ADA });

        const mine = await call('GET', '/api/waitlist', { user: BAYO });
        const offer = mine.body.offers[0];
        assertError(
          await call('POST', `/api/offers/${offer.id}/accept`, { user: ADA }),
          403,
          'FORBIDDEN',
        );
        const declined = await call('POST', `/api/offers/${offer.id}/decline`, { user: BAYO });
        assert.equal(declined.status, 200);
        assert.equal(declined.body.status, 'declined');
      });

      it('rejects acceptance after the server clock reaches the offer expiry', async () => {
        let clock = new Date('2026-12-07T12:00:00.000Z');
        await new Promise((resolve) => server.close(resolve));
        repository.close?.();
        gateway = createMockPaymentGateway();
        repository = await createSeededRepository(makeRepository);
        server = createTicketingServer({
          repository,
          paymentGateway: gateway,
          authSecret: SECRET,
          ticketSigningSecret: TICKET_SECRET,
          now: () => new Date(clock),
        });
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;

        const { tier } = await publishedEventWithTier({ capacity: 1 });
        const seller = (await book(ADA, tier.id, 1)).body;
        await call('POST', `/api/tiers/${tier.id}/waitlist`, {
          user: BAYO,
          body: { quantity: 1 },
        });
        await call('POST', `/api/bookings/${seller.reference}/cancel`, { user: ADA });
        const mine = await call('GET', '/api/waitlist', { user: BAYO });
        const offer = mine.body.offers[0];
        clock = new Date(Date.parse(offer.expiresAt));
        assertError(
          await call('POST', `/api/offers/${offer.id}/accept`, { user: BAYO }),
          409,
          'OFFER_EXPIRED',
        );
        assert.equal(gateway.chargeCount, 0);
      });

      it('rejects acceptance after the associated event is unpublished', async () => {
        const { event, tier } = await publishedEventWithTier({ capacity: 1 });
        const seller = (await book(ADA, tier.id, 1)).body;
        await call('POST', `/api/tiers/${tier.id}/waitlist`, {
          user: BAYO,
          body: { quantity: 1 },
        });
        await call('POST', `/api/bookings/${seller.reference}/cancel`, { user: ADA });
        const mine = await call('GET', '/api/waitlist', { user: BAYO });
        const offer = mine.body.offers[0];

        await call('POST', `/api/events/${event.id}/unpublish`, { user: ORGANIZER });
        assertError(
          await call('POST', `/api/offers/${offer.id}/accept`, { user: BAYO }),
          409,
          'INVALID_STATE',
        );
      });
    });
  });
}

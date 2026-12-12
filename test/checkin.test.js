import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketingServer } from '../src/server.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createTicketTokenSigner } from '../src/lib/ticketToken.js';
import { signToken } from '../src/lib/token.js';
import { createEventService } from '../src/services/eventService.js';
import { createBookingService } from '../src/services/bookingService.js';

const AUTH_SECRET = 'checkin-test-auth-secret-00000001';
const TICKET_SECRET = 'checkin-test-ticket-secret-0000001';
const FIXED_NOW = new Date('2027-01-15T12:00:00.000Z');
const AUTH_TOKEN = (userId, role) => signToken(
  { sub: userId, role },
  AUTH_SECRET,
  { now: () => FIXED_NOW.getTime() },
);

const REPOSITORIES = {
  memory: () => createMemoryRepository(),
  sqlite: () => createSqliteRepository(),
};

async function addEvent(eventService, organizerId, suffix) {
  const event = await eventService.createEvent(organizerId, {
    title: `Check-in Event ${suffix}`,
    city: 'Lagos',
    startsAt: '2027-02-15T12:00:00.000Z',
  });
  const tier = await eventService.addTier(organizerId, event.id, {
    name: 'General',
    priceCents: 50000,
    capacity: 10,
  });
  await eventService.publishEvent(organizerId, event.id);
  return { event, tier };
}

for (const [repositoryName, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`check-in API (${repositoryName} repository)`, () => {
    let repository;
    let server;
    let baseUrl;
    let eventService;
    let bookingService;
    let booking;
    let event;
    let tier;
    let ticketToken;
    let signerVerifications;

    beforeEach(async () => {
      repository = makeRepository();
      for (const [id, role] of [
        ['organizer-1', 'organizer'],
        ['attendee-1', 'attendee'],
        ['staff-1', 'staff'],
        ['staff-2', 'staff'],
        ['staff-3', 'staff'],
      ]) {
        await repository.insertUser({
          id,
          name: id,
          email: `${id}@example.test`,
          role,
          passwordHash: 'test-password-hash',
        });
      }

      eventService = createEventService({ repository });
      bookingService = createBookingService({
        repository,
        paymentGateway: createMockPaymentGateway(),
        now: () => FIXED_NOW,
      });
      ({ event, tier } = await addEvent(eventService, 'organizer-1', 'One'));
      booking = await bookingService.book('attendee-1', { tierId: tier.id, quantity: 1 });
      await bookingService.pay('attendee-1', booking.reference, { paymentToken: 'tok_success' });
      await eventService.assignStaff('organizer-1', event.id, 'staff-1');

      const signer = createTicketTokenSigner(TICKET_SECRET, {
        now: () => FIXED_NOW,
        authSecret: AUTH_SECRET,
      });
      ticketToken = signer.sign(booking.reference);
      signerVerifications = 0;
      const countedSigner = {
        sign: signer.sign,
        verify(token) {
          signerVerifications += 1;
          return signer.verify(token);
        },
      };
      server = createTicketingServer({
        repository,
        authSecret: AUTH_SECRET,
        ticketSigningSecret: TICKET_SECRET,
        ticketTokenSigner: countedSigner,
        now: () => FIXED_NOW,
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    afterEach(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
      repository?.close?.();
    });

    async function checkIn({ userId = 'staff-1', role = 'staff', eventId = event.id, token = ticketToken, extra = {} } = {}) {
      const headers = { 'content-type': 'application/json' };
      if (userId) headers.authorization = `Bearer ${AUTH_TOKEN(userId, role)}`;
      const response = await fetch(`${baseUrl}/api/checkin`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ eventId, token, ...extra }),
      });
      return { status: response.status, headers: response.headers, body: await response.json() };
    }

    it('checks in a paid ticket once, preserves inventory, and returns the first timestamp on duplicates', async () => {
      const first = await checkIn();
      assert.equal(first.status, 200);
      assert.deepEqual(first.body, {
        reference: booking.reference,
        eventId: event.id,
        status: 'checked_in',
        checkedInAt: FIXED_NOW.toISOString(),
      });
      assert.deepEqual(Object.keys(first.body).sort(), ['checkedInAt', 'eventId', 'reference', 'status']);
      assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
      assert.equal((await repository.findTier(tier.id)).sold, 1);

      const duplicate = await checkIn();
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.error.code, 'ALREADY_CHECKED_IN');
      assert.equal(duplicate.body.error.checkedInAt, first.body.checkedInAt);
      const saved = await repository.findBookingByReference(booking.reference);
      assert.equal(saved.status, 'checked_in');
      assert.equal(saved.checkedInAt, first.body.checkedInAt);
      assert.equal((await repository.findTier(tier.id)).sold, 1);
    });

    it('rejects missing, malformed, forged, altered, and client-supplied-reference tokens', async () => {
      const [encodedPayload] = ticketToken.split('.');
      const claims = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
      claims.reference = 'ABCDEFGH';
      const forgedPayload = `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${ticketToken.split('.')[1]}`;
      const alteredSignature = `${encodedPayload}.${Buffer.alloc(32, 7).toString('base64url')}`;

      for (const token of [null, '', 'not-a-token', forgedPayload, alteredSignature]) {
        const result = await checkIn({ token });
        assert.equal(result.status, 400);
        assert.equal(result.body.error.code, 'INVALID');
        assert.doesNotMatch(result.body.error.message, /secret|signature|attendee-1@example/);
      }
      const missing = await checkIn({ extra: { token: undefined } });
      assert.equal(missing.status, 400);
      assert.equal(missing.body.error.code, 'INVALID');

      const extraReference = await checkIn({ extra: { reference: 'ABCDEFGH' } });
      assert.equal(extraReference.status, 400);
      assert.equal(extraReference.body.error.code, 'VALIDATION');
      assert.equal((await repository.findBookingByReference(booking.reference)).status, 'paid');
    });

    it('requires authentication, current staff role, and assignment to the requested event', async () => {
      assert.equal((await checkIn({ userId: null })).status, 401);
      assert.equal((await checkIn({ userId: 'attendee-1', role: 'attendee' })).status, 403);
      assert.equal((await checkIn({ userId: 'staff-2' })).status, 403);
      assert.equal((await checkIn({ userId: 'staff-3' })).status, 403);

      const { event: otherEvent } = await addEvent(eventService, 'organizer-1', 'Two');
      await eventService.assignStaff('organizer-1', otherEvent.id, 'staff-2');
      assert.equal((await checkIn({ userId: 'staff-2' })).status, 403);

      const otherTier = (await repository.listTiersForEvent(otherEvent.id))[0];
      const otherBooking = await bookingService.book('attendee-1', { tierId: otherTier.id, quantity: 1 });
      await bookingService.pay('attendee-1', otherBooking.reference, { paymentToken: 'tok_success' });
      const otherToken = createTicketTokenSigner(TICKET_SECRET, {
        now: () => FIXED_NOW,
        authSecret: AUTH_SECRET,
      }).sign(otherBooking.reference);
      const wrongEvent = await checkIn({ userId: 'staff-1', token: otherToken, eventId: event.id });
      assert.equal(wrongEvent.status, 400);
      assert.equal(wrongEvent.body.error.code, 'INVALID');
      assert.equal((await repository.findBookingByReference(otherBooking.reference)).status, 'paid');
    });

    it('rejects pending, cancelled, refunded, expired, and refund-completing bookings', async () => {
      const current = await repository.findBookingByReference(booking.reference);
      const stamp = '2027-01-15T12:01:00.000Z';
      const ineligibleStates = [
        { status: 'pending', paidAt: null },
        { status: 'cancelled', cancelledAt: stamp },
        { status: 'refunded', cancelledAt: stamp, refundedAt: stamp },
        { status: 'cancelled', cancelledAt: stamp, expiredAt: stamp },
        {
          status: 'paid',
          refundGatewayRefundId: 'mock-refund-id',
          refundGatewaySucceededAt: stamp,
        },
      ];

      for (const change of ineligibleStates) {
        await repository.updateBooking({ ...current, ...change });
        const result = await checkIn();
        assert.equal(result.status, 409);
        assert.equal(result.body.error.code, 'INVALID_STATE');
        assert.equal((await repository.findBookingByReference(booking.reference)).checkedInAt, undefined);
      }
      assert.equal((await repository.findTier(tier.id)).sold, 1);
    });

    it('enforces the reusable 30-per-minute limiter before ticket signature verification', async () => {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const result = await checkIn({ token: 'invalid' });
        assert.equal(result.status, 400);
        assert.equal(result.body.error.code, 'INVALID');
      }
      assert.equal(signerVerifications, 30);

      const limited = await checkIn({ token: 'invalid' });
      assert.equal(limited.status, 429);
      assert.equal(limited.body.error.code, 'RATE_LIMITED');
      assert.equal(limited.headers.get('retry-after'), '60');
      assert.equal(limited.headers.get('content-security-policy') !== null, true);
      assert.equal(signerVerifications, 30);
    });
  });
}

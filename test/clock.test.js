import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createClock } from '../src/lib/clock.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';
import { ensureTestOrganizer } from './repositoryFixtures.js';

describe('clock', () => {
  it('returns a fresh deterministic Date from the injected time provider', () => {
    const fixedTime = new Date('2026-12-06T05:00:00.000Z');
    const clock = createClock({ now: () => fixedTime });

    const first = clock.now();
    first.setUTCFullYear(2030);

    assert.equal(clock.now().toISOString(), '2026-12-06T05:00:00.000Z');
    assert.notEqual(clock.now(), fixedTime);
  });

  it('uses the injected clock for booking timestamps', async () => {
    const repository = createMemoryRepository();
    await ensureTestOrganizer(repository, 'organizer-1');
    const events = createEventService({ repository });
    const event = await events.createEvent('organizer-1', {
      title: 'Clock Test',
      city: 'Lagos',
      startsAt: '2027-01-15T18:00:00.000Z',
    });
    const tier = await events.addTier('organizer-1', event.id, {
      name: 'General',
      priceCents: 100,
      capacity: 2,
    });
    await events.publishEvent('organizer-1', event.id);

    const clock = createClock({ now: () => new Date('2026-12-06T05:00:00.000Z') });
    const paymentGateway = createMockPaymentGateway();
    const bookings = createBookingService({
      repository,
      paymentGateway,
      now: clock.now,
    });

    const booking = await bookings.book('attendee-1', { tierId: tier.id, quantity: 1 });
    assert.equal(booking.createdAt, '2026-12-06T05:00:00.000Z');

    const paid = await bookings.pay('attendee-1', booking.reference, { paymentToken: 'tok_success' });
    assert.equal(paid.paidAt, '2026-12-06T05:00:00.000Z');

    const pending = await bookings.book('attendee-1', { tierId: tier.id, quantity: 1 });
    const cancelled = await bookings.cancel('attendee-1', pending.reference);
    assert.equal(cancelled.cancelledAt, '2026-12-06T05:00:00.000Z');
  });

  it('rejects a clock that does not return a valid date', () => {
    const clock = createClock({ now: () => 'not-a-date' });
    assert.throws(() => clock.now(), { name: 'RangeError' });
    assert.throws(() => createClock({ now: () => null }).now(), { name: 'RangeError' });
    assert.throws(() => createClock({ now: () => new Date(Number.NaN) }).now(), { name: 'RangeError' });
  });
});

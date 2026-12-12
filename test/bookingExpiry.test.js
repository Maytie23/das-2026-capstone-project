import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { createMaintenanceJob } from '../src/jobs/maintenance.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';
import { ensureTestOrganizer } from './repositoryFixtures.js';

const CREATED = new Date('2026-12-07T12:00:00.000Z');
const HOLD_MS = 15 * 60 * 1000;

const REPOSITORIES = {
  memory: () => ({ repository: createMemoryRepository(), db: undefined }),
  sqlite: () => {
    const db = openDatabase();
    return { repository: createSqliteRepository({ db }), db };
  },
};

async function setup(makeRepository, now) {
  const { repository } = makeRepository();
  await ensureTestOrganizer(repository);
  const events = createEventService({ repository });
  const gateway = createMockPaymentGateway();
  const bookings = createBookingService({ repository, paymentGateway: gateway, now });
  const event = await events.createEvent('org-1', {
    title: 'Expiry Test',
    city: 'Lagos',
    startsAt: '2026-12-08T12:00:00.000Z',
  });
  const tier = await events.addTier('org-1', event.id, {
    name: 'General',
    priceCents: 500,
    capacity: 3,
  });
  await events.publishEvent('org-1', event.id);
  const maintenance = createMaintenanceJob({ bookingService: bookings, now });
  return { repository, events, gateway, bookings, maintenance, tier };
}

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`unpaid booking expiry (${name} repository)`, () => {
    it('expires at the exact 15-minute boundary and repeated runs release inventory once', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value));
      try {
        const booking = await state.bookings.book('ada', { tierId: state.tier.id, quantity: 1 });
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);

        clock.value = new Date(CREATED.getTime() + HOLD_MS - 1);
        await state.maintenance.run();
        assert.equal((await state.repository.findBookingByReference(booking.reference)).status, 'pending');
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);

        clock.value = new Date(CREATED.getTime() + HOLD_MS);
        const expired = await state.maintenance.run();
        assert.equal(expired.length, 1);
        const saved = await state.repository.findBookingByReference(booking.reference);
        assert.equal(saved.status, 'cancelled');
        assert.equal(saved.expiredAt, clock.value.toISOString());
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);

        const repeated = await state.maintenance.run();
        assert.equal(repeated.length, 0);
        assert.equal((await state.repository.findBookingByReference(booking.reference)).status, 'cancelled');
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
      } finally {
        state.repository.close();
      }
    });

    it('never expires paid bookings', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value));
      try {
        const booking = await state.bookings.book('ada', { tierId: state.tier.id, quantity: 1 });
        await state.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });
        clock.value = new Date(CREATED.getTime() + HOLD_MS * 2);

        const expired = await state.maintenance.run();
        assert.equal(expired.length, 0);
        const saved = await state.repository.findBookingByReference(booking.reference);
        assert.equal(saved.status, 'paid');
        assert.equal(saved.expiredAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
      } finally {
        state.repository.close();
      }
    });

    it('expires multiple eligible bookings atomically and leaves inventory consistent', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value));
      try {
        const first = await state.bookings.book('ada', { tierId: state.tier.id, quantity: 1 });
        const second = await state.bookings.book('ada', { tierId: state.tier.id, quantity: 2 });
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 3);

        clock.value = new Date(CREATED.getTime() + HOLD_MS);
        const expired = await state.maintenance.run();
        assert.equal(expired.length, 2);
        assert.equal((await state.repository.findBookingByReference(first.reference)).status, 'cancelled');
        assert.equal((await state.repository.findBookingByReference(second.reference)).status, 'cancelled');
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
      } finally {
        state.repository.close();
      }
    });

    it('does not expire an unresolved payment attempt and expires after its definitive decline', async () => {
      const clock = { value: new Date(CREATED) };
      const gateway = {
        charge: async () => ({ status: 'processing' }),
        async refund() {
          throw new Error('Refund should not be called');
        },
      };
      const { repository } = makeRepository();
      await ensureTestOrganizer(repository);
      const events = createEventService({ repository });
      const bookings = createBookingService({
        repository,
        paymentGateway: gateway,
        now: () => new Date(clock.value),
      });
      const event = await events.createEvent('org-1', {
        title: 'Ambiguous Payment',
        city: 'Lagos',
        startsAt: '2026-12-08T12:00:00.000Z',
      });
      const tier = await events.addTier('org-1', event.id, {
        name: 'General',
        priceCents: 500,
        capacity: 2,
      });
      await events.publishEvent('org-1', event.id);
      try {
        const booking = await bookings.book('ada', { tierId: tier.id, quantity: 1 });
        await assert.rejects(
          bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' }),
          { code: 'INVALID_TRANSITION' },
        );
        const unresolved = await repository.findBookingByReference(booking.reference);
        assert.equal(unresolved.status, 'pending');
        assert.equal(unresolved.paymentInProgress, true);

        clock.value = new Date(CREATED.getTime() + HOLD_MS);
        const maintenance = createMaintenanceJob({
          bookingService: bookings,
          now: () => new Date(clock.value),
        });
        assert.equal((await maintenance.run()).length, 0);
        assert.equal((await repository.findBookingByReference(booking.reference)).status, 'pending');
        assert.equal((await repository.findTier(tier.id)).sold, 1);

        await repository.failPayment(
          booking.reference,
          'pending',
          unresolved.paymentAttemptId,
        );
        assert.equal((await maintenance.run()).length, 1);
        const declinedAndExpired = await repository.findBookingByReference(booking.reference);
        assert.equal(declinedAndExpired.status, 'cancelled');
        assert.equal(declinedAndExpired.expiredAt, clock.value.toISOString());
        assert.equal((await repository.findTier(tier.id)).sold, 0);
      } finally {
        repository.close();
      }
    });

    it('rejects payment at the exact hold boundary with BOOKING_EXPIRED', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value));
      try {
        const booking = await state.bookings.book('ada', { tierId: state.tier.id, quantity: 1 });
        clock.value = new Date(CREATED.getTime() + HOLD_MS);

        await assert.rejects(
          state.bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' }),
          { code: 'BOOKING_EXPIRED' },
        );
        const saved = await state.repository.findBookingByReference(booking.reference);
        assert.equal(saved.status, 'cancelled');
        assert.equal(saved.expiredAt, clock.value.toISOString());
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
      } finally {
        state.repository.close();
      }
    });
  });
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';
import { ensureTestOrganizer } from './repositoryFixtures.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const REPOSITORIES = {
  memory: () => ({ repository: createMemoryRepository(), db: undefined }),
  sqlite: () => {
    const db = openDatabase();
    return { repository: createSqliteRepository({ db }), db };
  },
};

async function paidBooking(
  makeRepository,
  { daysUntilEvent = 10, priceCents = 101, gateway, now = () => new Date(NOW) } = {},
) {
  const { repository } = makeRepository();
  await ensureTestOrganizer(repository);
  const events = createEventService({ repository });
  const paymentGateway = gateway ?? createMockPaymentGateway();
  const bookings = createBookingService({
    repository,
    paymentGateway,
    now,
  });
  const event = await events.createEvent('org-1', {
    title: 'Refund Test',
    city: 'Lagos',
    startsAt: new Date(NOW.getTime() + daysUntilEvent * DAY).toISOString(),
  });
  const tier = await events.addTier('org-1', event.id, {
    name: 'General',
    priceCents,
    capacity: 2,
  });
  await events.publishEvent('org-1', event.id);
  const pending = await bookings.book('ada', { tierId: tier.id, quantity: 1 });
  await bookings.pay('ada', pending.reference, { paymentToken: 'tok_success' });

  return { repository, events, bookings, paymentGateway, event, tier, booking: pending };
}

function trackGateway(gateway) {
  let refundCalls = 0;
  let lookupCalls = 0;
  return {
    charge: (...args) => gateway.charge(...args),
    refund: (...args) => {
      refundCalls += 1;
      return gateway.refund(...args);
    },
    lookupRefund: (...args) => {
      lookupCalls += 1;
      return gateway.lookupRefund(...args);
    },
    get refundCount() {
      return gateway.refundCount;
    },
    get refundCalls() {
      return refundCalls;
    },
    get lookupCalls() {
      return lookupCalls;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`paid booking cancellation (${name} repository)`, () => {
    it('refunds 100% exactly seven days before the event and releases seats', async () => {
      const state = await paidBooking(makeRepository, { daysUntilEvent: 7 });
      try {
        const result = await state.bookings.cancel('ada', state.booking.reference);

        assert.equal(result.status, 'refunded');
        assert.equal(result.refundAmountCents, 101);
        assert.equal(result.cancelledAt, NOW.toISOString());
        assert.equal(result.refundedAt, NOW.toISOString());
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
      } finally {
        state.repository.close();
      }
    });

    it('refunds half at exactly two days and floors odd cents', async () => {
      const state = await paidBooking(makeRepository, { daysUntilEvent: 2 });
      try {
        const result = await state.bookings.cancel('ada', state.booking.reference);
        assert.equal(result.status, 'refunded');
        assert.equal(result.refundAmountCents, 50);
        assert.equal(state.paymentGateway.refundCount, 1);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
      } finally {
        state.repository.close();
      }
    });

    it('cancels with zero refund without contacting a failing gateway and releases seats once', async () => {
      const gateway = trackGateway(createMockPaymentGateway({ refundFailures: 1 }));
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 1 + 23 / 24,
        gateway,
      });
      try {
        const result = await state.bookings.cancel('ada', state.booking.reference);
        assert.equal(result.status, 'cancelled');
        assert.equal(result.refundAmountCents, 0);
        assert.equal(result.refundedAt, NOW.toISOString());
        assert.equal(gateway.refundCalls, 0);
        assert.equal(gateway.refundCount, 0);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);

        await assert.rejects(
          state.bookings.cancel('ada', state.booking.reference),
          { code: 'INVALID_TRANSITION' },
        );
        const booking = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(booking.status, 'cancelled');
        assert.equal(booking.refundAmountCents, 0);
        assert.equal(booking.refundedAt, NOW.toISOString());
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        assert.equal(gateway.refundCalls, 0);
        assert.equal(gateway.refundCount, 0);
      } finally {
        state.repository.close();
      }
    });

    it('rejects cancellation after the event starts without refunding or releasing seats', async () => {
      const state = await paidBooking(makeRepository, { daysUntilEvent: 0 });
      try {
        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'EVENT_STARTED' });
        assert.equal((await state.repository.findBookingByReference(state.booking.reference)).status, 'paid');
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(state.paymentGateway.refundCount, 0);
      } finally {
        state.repository.close();
      }
    });

    it('rejects a failed-refund retry after the event starts without calling the gateway again', async () => {
      const clock = { value: new Date(NOW) };
      const gateway = trackGateway(createMockPaymentGateway({ refundFailures: 1 }));
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 3,
        gateway,
        now: () => new Date(clock.value),
      });
      try {
        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'REFUND_FAILED' });
        const failed = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(failed.status, 'paid');
        assert.equal(failed.refundAmountCents, 50);
        assert.equal(failed.refundedAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(gateway.refundCalls, 1);
        assert.equal(gateway.refundCount, 0);

        clock.value = new Date(new Date(state.event.startsAt).getTime() + 1_000);
        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'EVENT_STARTED' });
        const afterRetry = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(afterRetry.status, 'paid');
        assert.equal(afterRetry.refundAmountCents, 50);
        assert.equal(afterRetry.refundedAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(gateway.refundCalls, 1);
        assert.equal(gateway.lookupCalls, 1);
        assert.equal(gateway.refundCount, 0);
      } finally {
        state.repository.close();
      }
    });

    it('rechecks the event start immediately before refunding after asynchronous preparation', async () => {
      const clock = { value: new Date(NOW) };
      const gateway = trackGateway(createMockPaymentGateway());
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 3,
        gateway,
        now: () => new Date(clock.value),
      });
      const preparationStarted = deferred();
      const continuePreparation = deferred();
      const prepareRefundAmount = state.repository.prepareRefundAmount.bind(state.repository);
      state.repository.prepareRefundAmount = async (...args) => {
        preparationStarted.resolve();
        await continuePreparation.promise;
        return prepareRefundAmount(...args);
      };

      try {
        const cancelling = state.bookings.cancel('ada', state.booking.reference);
        await preparationStarted.promise;
        clock.value = new Date(new Date(state.event.startsAt).getTime() + 1_000);
        continuePreparation.resolve();

        await assert.rejects(cancelling, { code: 'EVENT_STARTED' });
        const saved = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(saved.status, 'paid');
        assert.equal(saved.refundAmountCents, 50);
        assert.equal(saved.refundGatewayRefundId, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(gateway.refundCalls, 0);
        assert.equal(gateway.refundCount, 0);
      } finally {
        state.repository.close();
      }
    });

    it('does not treat a failed read-only lookup as refund success after event start', async () => {
      const clock = { value: new Date(NOW) };
      const underlyingGateway = createMockPaymentGateway({ refundFailures: 1 });
      const gateway = trackGateway(underlyingGateway);
      let lookupCalls = 0;
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 3,
        gateway,
        now: () => new Date(clock.value),
      });
      gateway.lookupRefund = async () => {
        lookupCalls += 1;
        throw new Error('simulated lookup outage');
      };

      try {
        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'REFUND_FAILED' });
        clock.value = new Date(new Date(state.event.startsAt).getTime() + 1_000);

        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'EVENT_STARTED' });
        const saved = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(saved.status, 'paid');
        assert.equal(saved.refundAmountCents, 50);
        assert.equal(saved.refundGatewayRefundId, undefined);
        assert.equal(saved.refundGatewaySucceededAt, undefined);
        assert.equal(saved.refundedAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(gateway.refundCalls, 1);
        assert.equal(lookupCalls, 1);
        assert.equal(gateway.refundCount, 0);
      } finally {
        state.repository.close();
      }
    });

    it('recovers a confirmed gateway refund after event start and commits inventory only once', async () => {
      const clock = { value: new Date(NOW) };
      const gateway = trackGateway(createMockPaymentGateway({ delayMs: 5 }));
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 3,
        gateway,
        now: () => new Date(clock.value),
      });
      const cancelBookingAndReleaseSeats = state.repository.cancelBookingAndReleaseSeats.bind(state.repository);
      let rejectNextCancellation = true;
      state.repository.cancelBookingAndReleaseSeats = async (...args) => {
        if (rejectNextCancellation) {
          rejectNextCancellation = false;
          throw new Error('simulated cancellation transaction failure');
        }
        return cancelBookingAndReleaseSeats(...args);
      };

      try {
        await assert.rejects(
          state.bookings.cancel('ada', state.booking.reference),
          /simulated cancellation transaction failure/,
        );
        const processed = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(processed.status, 'paid');
        assert.equal(processed.refundAmountCents, 50);
        assert.ok(processed.refundGatewayRefundId);
        assert.equal(processed.refundGatewaySucceededAt, NOW.toISOString());
        assert.equal(processed.refundedAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(gateway.refundCalls, 1);
        assert.equal(gateway.refundCount, 1);

        clock.value = new Date(new Date(state.event.startsAt).getTime() + 1_000);
        const results = await Promise.allSettled([
          state.bookings.cancel('ada', state.booking.reference),
          state.bookings.cancel('ada', state.booking.reference),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
        assert.equal(results.find((result) => result.status === 'rejected').reason.code, 'INVALID_TRANSITION');

        const completed = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(completed.status, 'refunded');
        assert.equal(completed.refundAmountCents, 50);
        assert.equal(completed.refundGatewayRefundId, processed.refundGatewayRefundId);
        assert.equal(completed.refundGatewaySucceededAt, processed.refundGatewaySucceededAt);
        assert.equal(completed.refundedAt, clock.value.toISOString());
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        assert.equal(gateway.refundCalls, 1);
        assert.equal(gateway.lookupCalls, 0);
        assert.equal(gateway.refundCount, 1);
      } finally {
        state.repository.close();
      }
    });

    it('recovers a gateway success from read-only lookup if success metadata could not be persisted', async () => {
      const clock = { value: new Date(NOW) };
      const gateway = trackGateway(createMockPaymentGateway());
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 3,
        gateway,
        now: () => new Date(clock.value),
      });
      const recordRefundSuccess = state.repository.recordRefundSuccess.bind(state.repository);
      let rejectNextMarker = true;
      state.repository.recordRefundSuccess = async (...args) => {
        if (rejectNextMarker) {
          rejectNextMarker = false;
          throw new Error('simulated refund metadata failure');
        }
        return recordRefundSuccess(...args);
      };

      try {
        await assert.rejects(
          state.bookings.cancel('ada', state.booking.reference),
          /simulated refund metadata failure/,
        );
        const unrecorded = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(unrecorded.status, 'paid');
        assert.equal(unrecorded.refundAmountCents, 50);
        assert.equal(unrecorded.refundGatewayRefundId, undefined);
        assert.equal(unrecorded.refundGatewaySucceededAt, undefined);
        assert.equal(unrecorded.refundedAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(gateway.refundCalls, 1);
        assert.equal(gateway.refundCount, 1);

        clock.value = new Date(new Date(state.event.startsAt).getTime() + 1_000);
        const completed = await state.bookings.cancel('ada', state.booking.reference);
        assert.equal(completed.status, 'refunded');
        assert.equal(completed.refundAmountCents, 50);
        assert.equal(completed.refundedAt, clock.value.toISOString());
        const saved = await state.repository.findBookingByReference(state.booking.reference);
        assert.ok(saved.refundGatewayRefundId);
        assert.ok(saved.refundGatewaySucceededAt);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        assert.equal(gateway.refundCalls, 1);
        assert.equal(gateway.lookupCalls, 1);
        assert.equal(gateway.refundCount, 1);
      } finally {
        state.repository.close();
      }
    });

    it('rejects a repeated cancellation without releasing seats twice', async () => {
      const state = await paidBooking(makeRepository);
      try {
        await state.bookings.cancel('ada', state.booking.reference);
        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'INVALID_TRANSITION' });
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        assert.equal(state.paymentGateway.refundCount, 1);
      } finally {
        state.repository.close();
      }
    });

    it('allows only one of two concurrent cancellation transitions', async () => {
      const gateway = createMockPaymentGateway({ delayMs: 10 });
      const cancellationTimes = [
        new Date(NOW),
        new Date(NOW.getTime() + 60 * 60 * 1000),
      ];
      let useCancellationTimes = false;
      let clockCalls = 0;
      const now = () => {
        if (!useCancellationTimes) return new Date(NOW);
        const index = Math.min(clockCalls++, cancellationTimes.length - 1);
        return new Date(cancellationTimes[index]);
      };
      const state = await paidBooking(makeRepository, { daysUntilEvent: 7, gateway, now });
      useCancellationTimes = true;
      try {
        const results = await Promise.allSettled([
          state.bookings.cancel('ada', state.booking.reference),
          state.bookings.cancel('ada', state.booking.reference),
        ]);
        assert.equal(clockCalls, 6);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
        assert.equal(results.find((result) => result.status === 'rejected').reason.code, 'INVALID_TRANSITION');
        const saved = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(saved.status, 'refunded');
        assert.ok([50, 101].includes(saved.refundAmountCents));
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        const replay = await gateway.refund({
          chargeId: saved.chargeId,
          amountCents: saved.refundAmountCents,
          idempotencyKey: saved.reference,
        });
        assert.equal(replay.amountCents, saved.refundAmountCents);
        assert.equal(gateway.refundCount, 1);
      } finally {
        state.repository.close();
      }
    });

    it('releases seats once for concurrent zero-refund cancellation attempts', async () => {
      const gateway = trackGateway(createMockPaymentGateway({ refundFailures: 1 }));
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 1 + 23 / 24,
        gateway,
      });
      try {
        const results = await Promise.allSettled([
          state.bookings.cancel('ada', state.booking.reference),
          state.bookings.cancel('ada', state.booking.reference),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
        assert.equal(results.find((result) => result.status === 'rejected').reason.code, 'INVALID_TRANSITION');

        const booking = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(booking.status, 'cancelled');
        assert.equal(booking.refundAmountCents, 0);
        assert.equal(booking.refundedAt, NOW.toISOString());
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        assert.equal(gateway.refundCalls, 0);
        assert.equal(gateway.refundCount, 0);
      } finally {
        state.repository.close();
      }
    });

    it('does not overwrite an already prepared refund amount', async () => {
      const state = await paidBooking(makeRepository);
      try {
        const first = await state.repository.prepareRefundAmount(state.booking.reference, 'paid', 101);
        const repeated = await state.repository.prepareRefundAmount(state.booking.reference, 'paid', 50);
        assert.equal(first.refundAmountCents, 101);
        assert.equal(repeated.refundAmountCents, 101);
        assert.equal(repeated.status, 'paid');
        assert.equal(repeated.refundedAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
      } finally {
        state.repository.close();
      }
    });

    it('keeps the booking paid and inventory held when a refund fails, then safely retries', async () => {
      const clock = { value: new Date(NOW) };
      const gateway = createMockPaymentGateway({ refundFailures: 1 });
      const state = await paidBooking(makeRepository, {
        daysUntilEvent: 7,
        gateway,
        now: () => new Date(clock.value),
      });
      try {
        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'REFUND_FAILED' });
        const failed = await state.repository.findBookingByReference(state.booking.reference);
        assert.equal(failed.status, 'paid');
        assert.equal(failed.refundAmountCents, 101);
        assert.equal(failed.refundedAt, undefined);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);

        clock.value = new Date(clock.value.getTime() + 60 * 60 * 1000);
        const result = await state.bookings.cancel('ada', state.booking.reference);
        assert.equal(result.status, 'refunded');
        assert.equal(result.refundAmountCents, 101);
        assert.equal(gateway.refundCount, 1);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
      } finally {
        state.repository.close();
      }
    });

    it('does not release inventory for a state that cannot transition to cancelled', async () => {
      const state = await paidBooking(makeRepository);
      try {
        const stored = await state.repository.findBookingByReference(state.booking.reference);
        await state.repository.updateBooking({ ...stored, status: 'checked_in' });
        await assert.rejects(state.bookings.cancel('ada', state.booking.reference), { code: 'INVALID_TRANSITION' });
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 1);
        assert.equal(state.paymentGateway.refundCount, 0);
      } finally {
        state.repository.close();
      }
    });
  });
}

describe('SQLite cancellation rollback', () => {
  it('rolls back a zero-refund cancellation and retries without contacting the gateway', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    const gateway = trackGateway(createMockPaymentGateway({ refundFailures: 1 }));
    const state = await paidBooking(() => ({ repository, db }), {
      daysUntilEvent: 1 + 23 / 24,
      gateway,
    });
    try {
      db.exec(`
        CREATE TRIGGER reject_zero_refund_completion
        BEFORE UPDATE OF cancelled_at ON bookings
        BEGIN
          SELECT RAISE(ABORT, 'zero-refund completion blocked for retry test');
        END;
      `);

      await assert.rejects(
        state.bookings.cancel('ada', state.booking.reference),
        /zero-refund completion blocked for retry test/,
      );
      const failed = await repository.findBookingByReference(state.booking.reference);
      assert.equal(failed.status, 'paid');
      assert.equal(failed.refundAmountCents, 0);
      assert.equal(failed.refundedAt, undefined);
      assert.equal((await repository.findTier(state.tier.id)).sold, 1);
      assert.equal(gateway.refundCalls, 0);
      assert.equal(gateway.refundCount, 0);

      db.exec('DROP TRIGGER reject_zero_refund_completion');
      const result = await state.bookings.cancel('ada', state.booking.reference);
      const completed = await repository.findBookingByReference(state.booking.reference);
      assert.equal(result.status, 'cancelled');
      assert.equal(completed.status, 'cancelled');
      assert.equal(completed.refundAmountCents, 0);
      assert.equal(completed.refundedAt, NOW.toISOString());
      assert.equal((await repository.findTier(state.tier.id)).sold, 0);
      assert.equal(gateway.refundCalls, 0);
      assert.equal(gateway.refundCount, 0);
    } finally {
      repository.close();
    }
  });

  it('retries before event start after a transaction failure without another gateway refund', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    const gateway = trackGateway(createMockPaymentGateway());
    const state = await paidBooking(() => ({ repository, db }), { gateway });
    try {
      db.exec(`
        CREATE TRIGGER reject_refund_completion
        BEFORE UPDATE OF cancelled_at ON bookings
        BEGIN
          SELECT RAISE(ABORT, 'refund completion blocked for retry test');
        END;
      `);

      await assert.rejects(
        state.bookings.cancel('ada', state.booking.reference),
        /refund completion blocked for retry test/,
      );
      const failed = await repository.findBookingByReference(state.booking.reference);
      assert.equal(failed.status, 'paid');
      assert.equal(failed.refundAmountCents, 101);
      assert.ok(failed.refundGatewayRefundId);
      assert.equal(failed.refundedAt, undefined);
      assert.equal((await repository.findTier(state.tier.id)).sold, 1);
      assert.equal(gateway.refundCalls, 1);
      assert.equal(gateway.refundCount, 1);

      db.exec('DROP TRIGGER reject_refund_completion');
      const result = await state.bookings.cancel('ada', state.booking.reference);
      const completed = await repository.findBookingByReference(state.booking.reference);
      assert.equal(result.status, 'refunded');
      assert.equal(completed.status, 'refunded');
      assert.equal(completed.refundAmountCents, 101);
      assert.ok(completed.refundGatewayRefundId);
      assert.ok(completed.refundGatewaySucceededAt);
      assert.equal(completed.refundedAt, NOW.toISOString());
      assert.equal((await repository.findTier(state.tier.id)).sold, 0);
      assert.equal(gateway.refundCalls, 1);
      assert.equal(gateway.lookupCalls, 0);
      assert.equal(gateway.refundCount, 1);
    } finally {
      repository.close();
    }
  });

  it('recovers a successful refund after a transaction rollback and event start', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    const gateway = trackGateway(createMockPaymentGateway());
    const clock = { value: new Date(NOW) };
    const state = await paidBooking(() => ({ repository, db }), {
      daysUntilEvent: 7,
      gateway,
      now: () => new Date(clock.value),
    });
    try {
      db.exec(`
        CREATE TRIGGER reject_refund_completion
        BEFORE UPDATE OF refunded_at ON bookings
        BEGIN
          SELECT RAISE(ABORT, 'refund completion blocked for test');
        END;
      `);

      await assert.rejects(
        state.bookings.cancel('ada', state.booking.reference),
        /refund completion blocked for test/,
      );
      const failed = await repository.findBookingByReference(state.booking.reference);
      assert.equal(failed.status, 'paid');
      assert.equal(failed.refundAmountCents, 101);
      assert.ok(failed.refundGatewayRefundId);
      assert.equal(failed.refundGatewaySucceededAt, NOW.toISOString());
      assert.equal(failed.refundedAt, undefined);
      assert.equal((await repository.findTier(state.tier.id)).sold, 1);
      assert.equal(gateway.refundCount, 1);
      assert.equal(gateway.refundCalls, 1);

      clock.value = new Date(new Date(state.event.startsAt).getTime() + 1_000);
      db.exec('DROP TRIGGER reject_refund_completion');
      const result = await state.bookings.cancel('ada', state.booking.reference);
      assert.equal(result.status, 'refunded');
      assert.equal(result.refundAmountCents, 101);
      assert.equal(result.refundGatewayRefundId, undefined);
      assert.equal(result.refundGatewaySucceededAt, undefined);
      assert.equal(result.refundedAt, clock.value.toISOString());
      assert.equal(gateway.refundCount, 1);
      assert.equal(gateway.refundCalls, 1);
      assert.equal(gateway.lookupCalls, 0);
      assert.equal((await repository.findTier(state.tier.id)).sold, 0);
    } finally {
      repository.close();
    }
  });

  it('preserves the original SQLite error when RAISE(ROLLBACK) ends the transaction', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    const gateway = createMockPaymentGateway();
    const state = await paidBooking(() => ({ repository, db }), { gateway });
    try {
      db.exec(`
        CREATE TRIGGER rollback_refund_completion
        BEFORE UPDATE OF cancelled_at ON bookings
        BEGIN
          SELECT RAISE(ROLLBACK, 'sentinel cancellation transaction failure');
        END;
      `);

      await assert.rejects(
        state.bookings.cancel('ada', state.booking.reference),
        /sentinel cancellation transaction failure/,
      );
      const booking = await repository.findBookingByReference(state.booking.reference);
      assert.equal(booking.status, 'paid');
      assert.equal(booking.refundAmountCents, 101);
      assert.equal(booking.refundedAt, undefined);
      assert.equal((await repository.findTier(state.tier.id)).sold, 1);
      assert.equal(gateway.refundCount, 1);
    } finally {
      repository.close();
    }
  });

  it('rolls back the status transition when inventory release fails', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    const state = await paidBooking(() => ({ repository, db }));
    try {
      db.exec(`
        CREATE TRIGGER reject_inventory_release
        BEFORE UPDATE OF sold ON ticket_tiers
        WHEN NEW.sold < OLD.sold
        BEGIN
          SELECT RAISE(ABORT, 'inventory release blocked for test');
        END;
      `);

      await assert.rejects(
        state.bookings.cancel('ada', state.booking.reference),
        /inventory release blocked for test/,
      );
      assert.equal((await repository.findBookingByReference(state.booking.reference)).status, 'paid');
      assert.equal((await repository.findTier(state.tier.id)).sold, 1);
    } finally {
      repository.close();
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';
import { ensureTestOrganizer } from './repositoryFixtures.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const REPOSITORIES = {
  memory: () => ({ repository: createMemoryRepository(), db: undefined }),
  sqlite: () => {
    const db = openDatabase();
    return { repository: createSqliteRepository({ db }), db };
  },
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function pendingBooking(repository, paymentGateway) {
  await ensureTestOrganizer(repository);
  const events = createEventService({ repository });
  const bookings = createBookingService({
    repository,
    paymentGateway,
    now: () => new Date(NOW),
  });
  const event = await events.createEvent('org-1', {
    title: 'Payment Race',
    city: 'Lagos',
    startsAt: '2027-01-15T17:00:00.000Z',
  });
  const tier = await events.addTier('org-1', event.id, {
    name: 'General',
    priceCents: 500,
    capacity: 2,
  });
  await events.publishEvent('org-1', event.id);
  const booking = await bookings.book('ada', { tierId: tier.id, quantity: 1 });
  return { bookings, booking, tier, repository };
}

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`payment and pending cancellation (${name} repository)`, () => {
    it('does not release seats while a payment is in progress, then retains them after success', async () => {
      const chargeStarted = deferred();
      const chargeResult = deferred();
      let chargeCalls = 0;
      const gateway = {
        charge(input) {
          chargeCalls += 1;
          chargeStarted.resolve(input);
          return chargeResult.promise;
        },
        async refund() {
          throw new Error('Refund should not be called');
        },
      };
      const { repository } = makeRepository();
      const state = await pendingBooking(repository, gateway);

      try {
        const paying = state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' });
        const request = await chargeStarted.promise;
        assert.equal(request.idempotencyKey, state.booking.reference);

        await assert.rejects(
          state.bookings.cancel('ada', state.booking.reference),
          { code: 'INVALID_TRANSITION' },
        );
        const inProgress = await repository.findBookingByReference(state.booking.reference);
        assert.equal(inProgress.status, 'pending');
        assert.equal(inProgress.paymentInProgress, true);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);
        assert.equal(chargeCalls, 1);

        chargeResult.resolve({ status: 'succeeded', chargeId: 'ch_controlled' });
        const paid = await paying;
        const stored = await repository.findBookingByReference(state.booking.reference);
        assert.equal(paid.status, 'paid');
        assert.equal(stored.status, 'paid');
        assert.notEqual(stored.paymentInProgress, true);
        assert.equal(stored.paymentAttemptId, undefined);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);
        assert.equal(chargeCalls, 1);
      } finally {
        repository.close();
      }
    });

    it('keeps cancellation that wins first terminal and prevents a later charge', async () => {
      let chargeCalls = 0;
      const gateway = {
        async charge() {
          chargeCalls += 1;
          return { status: 'succeeded', chargeId: 'ch_too_late' };
        },
        async refund() {
          throw new Error('Refund should not be called');
        },
      };
      const { repository } = makeRepository();
      const state = await pendingBooking(repository, gateway);

      try {
        const cancelled = await state.bookings.cancel('ada', state.booking.reference);
        assert.equal(cancelled.status, 'cancelled');
        assert.equal((await repository.findTier(state.tier.id)).sold, 0);

        await assert.rejects(
          state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' }),
          { code: 'INVALID_TRANSITION' },
        );
        const stored = await repository.findBookingByReference(state.booking.reference);
        assert.equal(stored.status, 'cancelled');
        assert.notEqual(stored.paymentInProgress, true);
        assert.equal((await repository.findTier(state.tier.id)).sold, 0);
        assert.equal(chargeCalls, 0);
      } finally {
        repository.close();
      }
    });

    it('returns a declined payment to pending so a retry can safely pay', async () => {
      const gateway = createMockPaymentGateway();
      const { repository } = makeRepository();
      const state = await pendingBooking(repository, gateway);

      try {
        await assert.rejects(
          state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_declined' }),
          { code: 'PAYMENT_DECLINED' },
        );
        const declined = await repository.findBookingByReference(state.booking.reference);
        assert.equal(declined.status, 'pending');
        assert.notEqual(declined.paymentInProgress, true);
        assert.equal(declined.paymentAttemptId, undefined);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);

        const paid = await state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' });
        const stored = await repository.findBookingByReference(state.booking.reference);
        assert.equal(paid.status, 'paid');
        assert.equal(stored.status, 'paid');
        assert.notEqual(stored.paymentInProgress, true);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);
        assert.equal(gateway.chargeCount, 1);
      } finally {
        repository.close();
      }
    });

    it('reuses the persisted attempt after an unresolved payment response', async () => {
      let attemptId;
      let chargeCalls = 0;
      const gateway = {
        async charge(input) {
          chargeCalls += 1;
          if (attemptId === undefined) {
            attemptId = input.paymentAttemptId;
            return { status: 'processing' };
          }
          assert.equal(input.paymentAttemptId, attemptId);
          return { status: 'succeeded', chargeId: 'ch_recovered' };
        },
        async refund() {
          throw new Error('Refund should not be called');
        },
      };
      const { repository } = makeRepository();
      const state = await pendingBooking(repository, gateway);

      try {
        await assert.rejects(
          state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' }),
          { code: 'INVALID_TRANSITION' },
        );
        const unresolved = await repository.findBookingByReference(state.booking.reference);
        assert.equal(unresolved.status, 'pending');
        assert.equal(unresolved.paymentInProgress, true);
        assert.equal(unresolved.paymentAttemptId, attemptId);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);

        const paid = await state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' });
        assert.equal(paid.status, 'paid');
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);
        assert.equal(chargeCalls, 2);
      } finally {
        repository.close();
      }
    });

    it('allows concurrent payment requests to claim only one attempt and produce one effective charge', async () => {
      const gatewayStarted = deferred();
      const gatewayResult = deferred();
      let attemptId;
      let effectiveChargeCount = 0;
      const gateway = {
        async charge(input) {
          if (attemptId === undefined) {
            attemptId = input.paymentAttemptId;
            gatewayStarted.resolve(input);
            const result = await gatewayResult.promise;
            effectiveChargeCount += 1;
            return result;
          }
          assert.equal(input.paymentAttemptId, attemptId);
          return { status: 'processing', amountCents: input.amountCents };
        },
        async refund() {
          throw new Error('Refund should not be called');
        },
      };
      const { repository } = makeRepository();
      const state = await pendingBooking(repository, gateway);

      try {
        const firstPay = state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' });
        const firstRequest = await gatewayStarted.promise;
        assert.equal(firstRequest.idempotencyKey, state.booking.reference);

        await assert.rejects(
          state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' }),
          { code: 'INVALID_TRANSITION' },
        );

        gatewayResult.resolve({ status: 'succeeded', chargeId: 'ch_concurrent' });
        const paid = await firstPay;
        const stored = await repository.findBookingByReference(state.booking.reference);
        assert.equal(paid.status, 'paid');
        assert.equal(stored.status, 'paid');
        assert.equal(effectiveChargeCount, 1);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);
      } finally {
        repository.close();
      }
    });

    it('recovers from a thrown gateway response with the original attempt and gateway idempotency', async () => {
      const underlyingGateway = createMockPaymentGateway();
      let throwAfterAcceptance = true;
      let firstAttemptId;
      let firstRequest;
      const gateway = {
        async charge(input) {
          firstRequest ??= input;
          assert.equal(input.idempotencyKey, firstRequest.idempotencyKey);
          if (firstAttemptId === undefined) firstAttemptId = input.paymentAttemptId;
          assert.equal(input.paymentAttemptId, firstAttemptId);

          const result = await underlyingGateway.charge(input);
          if (throwAfterAcceptance) {
            throwAfterAcceptance = false;
            throw new Error('gateway response lost');
          }
          return result;
        },
        async refund() {
          throw new Error('Refund should not be called');
        },
      };
      const { repository } = makeRepository();
      const state = await pendingBooking(repository, gateway);

      try {
        await assert.rejects(
          state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' }),
          /gateway response lost/,
        );
        const ambiguous = await repository.findBookingByReference(state.booking.reference);
        assert.equal(ambiguous.status, 'pending');
        assert.equal(ambiguous.paymentInProgress, true);
        assert.equal(ambiguous.paymentAttemptId, firstAttemptId);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);

        const paid = await state.bookings.pay('ada', state.booking.reference, { paymentToken: 'tok_success' });
        const stored = await repository.findBookingByReference(state.booking.reference);
        assert.equal(paid.status, 'paid');
        assert.equal(stored.status, 'paid');
        assert.notEqual(stored.paymentInProgress, true);
        assert.equal(stored.paymentAttemptId, undefined);
        assert.equal(underlyingGateway.chargeCount, 1);
        assert.equal((await repository.findTier(state.tier.id)).sold, 1);
      } finally {
        repository.close();
      }
    });
  });
}

it('uses SQLite state across repository connections to block cancellation during payment', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ticketing-payment-race-'));
  const path = join(directory, 'ticketing.db');
  const firstRepository = createSqliteRepository({ path });
  const secondRepository = createSqliteRepository({ path });
  const chargeStarted = deferred();
  const chargeResult = deferred();
  const gateway = {
    charge(input) {
      chargeStarted.resolve(input);
      return chargeResult.promise;
    },
    async refund() {
      throw new Error('Refund should not be called');
    },
  };
  try {
    const first = await pendingBooking(firstRepository, gateway);
    const secondBookings = createBookingService({
      repository: secondRepository,
      paymentGateway: gateway,
      now: () => new Date(NOW),
    });
    const paying = first.bookings.pay('ada', first.booking.reference, { paymentToken: 'tok_success' });
    await chargeStarted.promise;

    await assert.rejects(
      secondBookings.cancel('ada', first.booking.reference),
      { code: 'INVALID_TRANSITION' },
    );
    assert.equal((await secondRepository.findTier(first.tier.id)).sold, 1);

    chargeResult.resolve({ status: 'succeeded', chargeId: 'ch_cross_connection' });
    assert.equal((await paying).status, 'paid');
    assert.equal((await secondRepository.findBookingByReference(first.booking.reference)).status, 'paid');
    assert.equal((await secondRepository.findTier(first.tier.id)).sold, 1);
  } finally {
    firstRepository.close();
    secondRepository.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatCountdown, remainingSeconds } from '../public/js/ui.js';

const api = await import('../public/js/api.js?checkout-tests');

async function createBooking(quantity = 1) {
  return api.createBooking({ tierId: 'tier-food-entry', quantity });
}

describe('mock checkout', () => {
  it('counts down to zero without returning negative time', () => {
    assert.equal(remainingSeconds(10_000, 1_001), 9);
    assert.equal(remainingSeconds(10_001, 1_000), 10);
    assert.equal(remainingSeconds(999, 1_000), 0);
    assert.equal(formatCountdown(600), '10:00');
    assert.equal(formatCountdown(59), '00:59');
    assert.equal(formatCountdown(0), '00:00');
    assert.equal(formatCountdown(-1), '00:00');
  });

  it('uses the booking amount in whole cents and confirms a successful payment', async () => {
    const booking = await createBooking(2);
    assert.equal(booking.amountCents, 500_000);

    const paid = await api.pay(booking.reference, 'tok_success');
    assert.equal(paid.status, 'paid');
    assert.equal(paid.reference, booking.reference);
    await assert.rejects(
      api.pay(booking.reference, 'tok_success'),
      (error) => error.status === 409 && error.code === 'INVALID_TRANSITION',
    );
  });

  it('keeps a declined booking pending and permits a retry', async () => {
    const booking = await createBooking();

    await assert.rejects(
      api.pay(booking.reference, 'tok_declined'),
      (error) => error.code === 'PAYMENT_DECLINED',
    );
    const paid = await api.pay(booking.reference, 'tok_success');
    assert.equal(paid.status, 'paid');
  });

  it('rejects invalid payment methods and booking references safely', async () => {
    const booking = await createBooking();

    for (const paymentToken of ['tok_unknown', '', undefined]) {
      await assert.rejects(
        api.pay(booking.reference, paymentToken),
        (error) => error.status === 400 && error.code === 'VALIDATION',
      );
    }
    await assert.rejects(
      api.pay('NO-SUCH-BOOKING', 'tok_success'),
      (error) => error.status === 404 && error.code === 'NOT_FOUND',
    );

    const paid = await api.pay(booking.reference, 'tok_success');
    assert.equal(paid.status, 'paid');
  });

  it('rejects payment if the hold expires while the request is in flight', async () => {
    const originalNow = Date.now;
    let now = Date.parse('2026-12-05T00:00:00.000Z');
    Date.now = () => now;
    try {
      const booking = await createBooking();
      now = Date.parse(booking.holdUntil) - 100;
      const payment = api.pay(booking.reference, 'tok_success');
      now += 100;

      await assert.rejects(
        payment,
        (error) => error.code === 'HOLD_EXPIRED',
      );
    } finally {
      Date.now = originalNow;
    }
  });

  it('rejects a second simultaneous payment request after the first succeeds', async () => {
    const booking = await createBooking();
    const results = await Promise.allSettled([
      api.pay(booking.reference, 'tok_success'),
      api.pay(booking.reference, 'tok_success'),
    ]);

    const paid = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.equal(paid.length, 1);
    assert.equal(paid[0].value.status, 'paid');
    assert.equal(paid[0].value.reference, booking.reference);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'INVALID_TRANSITION');
  });
});

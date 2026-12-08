import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';

describe('mock payment gateway refunds', () => {
  it('returns the original refund for duplicate idempotency keys', async () => {
    const gateway = createMockPaymentGateway();
    const charge = await gateway.charge({
      amountCents: 101,
      paymentToken: 'tok_success',
      idempotencyKey: 'BOOKREF1',
    });
    const input = {
      chargeId: charge.chargeId,
      amountCents: 50,
      idempotencyKey: 'BOOKREF1',
    };

    const first = await gateway.refund(input);
    const second = await gateway.refund(input);

    assert.deepEqual(second, first);
    assert.equal(first.status, 'succeeded');
    assert.equal(first.amountCents, 50);
    assert.equal(gateway.refundCount, 1);
  });

  it('looks up only an existing successful refund without processing another refund', async () => {
    const gateway = createMockPaymentGateway({ refundFailures: 1 });
    const charge = await gateway.charge({
      amountCents: 101,
      paymentToken: 'tok_success',
      idempotencyKey: 'BOOKREF1',
    });
    const input = {
      chargeId: charge.chargeId,
      amountCents: 50,
      idempotencyKey: 'BOOKREF1',
    };

    assert.equal(await gateway.lookupRefund(input), undefined);
    assert.equal(gateway.refundCount, 0, 'lookup must not initiate a refund');
    assert.equal((await gateway.refund(input)).status, 'failed');
    assert.equal(await gateway.lookupRefund(input), undefined);
    const succeeded = await gateway.refund(input);

    assert.equal(succeeded.status, 'succeeded');
    assert.deepEqual(await gateway.lookupRefund(input), succeeded);
    assert.equal(await gateway.lookupRefund({ ...input, amountCents: 49 }), undefined);
    assert.equal(await gateway.lookupRefund({ ...input, chargeId: 'ch_mismatch' }), undefined);
    assert.equal(await gateway.lookupRefund({ ...input, idempotencyKey: 'BOOKREF2' }), undefined);
    assert.equal(gateway.refundCount, 1);
  });

  it('rejects refunding a charge with a different idempotency key', async () => {
    const gateway = createMockPaymentGateway();
    const charge = await gateway.charge({
      amountCents: 101,
      paymentToken: 'tok_success',
      idempotencyKey: 'BOOKREF1',
    });

    const mismatched = await gateway.refund({
      chargeId: charge.chargeId,
      amountCents: 50,
      idempotencyKey: 'BOOKREF2',
    });

    assert.equal(mismatched.status, 'failed');
    assert.equal(gateway.refundCount, 0);
    const correct = await gateway.refund({
      chargeId: charge.chargeId,
      amountCents: 50,
      idempotencyKey: 'BOOKREF1',
    });
    assert.equal(correct.status, 'succeeded');
    assert.equal(gateway.refundCount, 1);
  });

  it('rejects reusing a successful refund key with a different amount', async () => {
    const gateway = createMockPaymentGateway();
    const charge = await gateway.charge({
      amountCents: 101,
      paymentToken: 'tok_success',
      idempotencyKey: 'BOOKREF1',
    });
    const original = {
      chargeId: charge.chargeId,
      amountCents: 50,
      idempotencyKey: 'BOOKREF1',
    };
    const first = await gateway.refund(original);

    const conflicting = await gateway.refund({ ...original, amountCents: 49 });

    assert.equal(conflicting.status, 'failed');
    assert.deepEqual(await gateway.refund(original), first);
    assert.equal(gateway.refundCount, 1);
  });

  it('rejects reusing a successful refund key with a different charge', async () => {
    const gateway = createMockPaymentGateway();
    const firstCharge = await gateway.charge({
      amountCents: 101,
      paymentToken: 'tok_success',
      idempotencyKey: 'BOOKREF1',
    });
    const secondCharge = await gateway.charge({
      amountCents: 202,
      paymentToken: 'tok_success',
      idempotencyKey: 'BOOKREF2',
    });
    const original = {
      chargeId: firstCharge.chargeId,
      amountCents: 50,
      idempotencyKey: 'BOOKREF1',
    };
    await gateway.refund(original);

    const conflicting = await gateway.refund({ ...original, chargeId: secondCharge.chargeId });

    assert.equal(conflicting.status, 'failed');
    assert.equal(gateway.refundCount, 1);
  });

  it('does not cache a failed refund, so a retry can succeed', async () => {
    const gateway = createMockPaymentGateway({ refundFailures: 1 });
    const charge = await gateway.charge({
      amountCents: 101,
      paymentToken: 'tok_success',
      idempotencyKey: 'BOOKREF2',
    });
    const input = {
      chargeId: charge.chargeId,
      amountCents: 101,
      idempotencyKey: 'BOOKREF2',
    };

    assert.equal((await gateway.refund(input)).status, 'failed');
    assert.equal((await gateway.refund({ ...input, amountCents: 50 })).status, 'failed');
    assert.equal((await gateway.refund(input)).status, 'succeeded');
    assert.equal((await gateway.refund(input)).status, 'succeeded');
    assert.equal(gateway.refundCount, 1);
  });
});

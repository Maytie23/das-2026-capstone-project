// A pretend payment provider. No real money moves.
//
// It never sees a card number. In a real shop the browser sends the card to the
// provider and gets back a token; we only ever pass that token along.
// For the mock, the token decides the outcome:
//   'tok_success'  -> the charge succeeds
//   'tok_declined' -> the charge is declined
// Any other token is treated as declined as well.
//
// charge() is idempotent: a second successful call with the same key returns the
// first charge instead of charging again. A declined attempt is not remembered,
// so the attendee can try again with another card.

import { newId } from '../domain/ids.js';

export const SUCCESS_TOKEN = 'tok_success';
export const DECLINED_TOKEN = 'tok_declined';

export function createMockPaymentGateway({ delayMs = 0, refundFailures = 0 } = {}) {
  const chargesByKey = new Map();
  const chargeAttemptsByKey = new Map();
  const activeChargeAttemptByKey = new Map();
  const refundRequestsByKey = new Map();
  const refundsByKey = new Map();
  let chargeCount = 0;
  let refundCount = 0;
  let remainingRefundFailures = refundFailures;

  return {
    async charge({ amountCents, paymentToken, idempotencyKey, paymentAttemptId = newId() }) {
      const previous = chargesByKey.get(idempotencyKey);
      if (previous) {
        if (previous.amountCents !== amountCents) {
          return { status: 'failed', reason: 'Idempotency key reused with a different charge amount' };
        }
        return { ...previous };
      }

      let attempts = chargeAttemptsByKey.get(idempotencyKey);
      if (!attempts) {
        attempts = new Map();
        chargeAttemptsByKey.set(idempotencyKey, attempts);
      }
      const priorAttempt = attempts.get(paymentAttemptId);
      if (priorAttempt) return { ...priorAttempt };

      if (activeChargeAttemptByKey.has(idempotencyKey)) {
        return { status: 'processing', amountCents };
      }

      attempts.set(paymentAttemptId, { status: 'processing', amountCents });
      activeChargeAttemptByKey.set(idempotencyKey, paymentAttemptId);
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

      if (paymentToken !== SUCCESS_TOKEN) {
        const declined = { status: 'declined', reason: 'Card declined' };
        attempts.set(paymentAttemptId, declined);
        activeChargeAttemptByKey.delete(idempotencyKey);
        return declined;
      }

      chargeCount += 1;
      const result = { status: 'succeeded', chargeId: `ch_${newId()}`, amountCents };
      chargesByKey.set(idempotencyKey, result);
      attempts.set(paymentAttemptId, result);
      activeChargeAttemptByKey.delete(idempotencyKey);
      return result;
    },

    async refund({ chargeId, amountCents, idempotencyKey }) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

      const request = refundRequestsByKey.get(idempotencyKey);
      if (request && (request.chargeId !== chargeId || request.amountCents !== amountCents)) {
        return { status: 'failed', reason: 'Idempotency key reused with different refund parameters' };
      }

      const charge = chargesByKey.get(idempotencyKey);
      if (
        !charge
        || charge.chargeId !== chargeId
        || !Number.isSafeInteger(amountCents)
        || amountCents < 0
        || amountCents > charge.amountCents
      ) {
        return { status: 'failed', reason: 'Refund parameters do not match the original charge' };
      }

      const previous = refundsByKey.get(idempotencyKey);
      if (previous) return { ...previous.result };

      if (!request) refundRequestsByKey.set(idempotencyKey, { chargeId, amountCents });
      if (remainingRefundFailures > 0) {
        remainingRefundFailures -= 1;
        return { status: 'failed', reason: 'Refund failed' };
      }

      refundCount += 1;
      const result = { status: 'succeeded', refundId: `rf_${newId()}`, amountCents };
      refundsByKey.set(idempotencyKey, { chargeId, amountCents, result });
      return { ...result };
    },

    async lookupRefund({ chargeId, amountCents, idempotencyKey }) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

      const charge = chargesByKey.get(idempotencyKey);
      const request = refundRequestsByKey.get(idempotencyKey);
      const refund = refundsByKey.get(idempotencyKey);
      if (
        !charge
        || charge.chargeId !== chargeId
        || !request
        || request.chargeId !== chargeId
        || request.amountCents !== amountCents
        || !refund
        || refund.chargeId !== chargeId
        || refund.amountCents !== amountCents
      ) {
        return undefined;
      }

      return { ...refund.result };
    },

    // For tests: how many times money was actually taken or returned.
    get chargeCount() {
      return chargeCount;
    },
    get refundCount() {
      return refundCount;
    },
    failNextRefund() {
      remainingRefundFailures += 1;
    },
  };
}

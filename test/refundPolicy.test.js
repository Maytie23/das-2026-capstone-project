import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateRefund } from '../src/domain/refundPolicy.js';
import { DomainError } from '../src/domain/errors.js';

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-06T05:00:00.000Z');

function refundAt({ days = 0, hours = 0, amountCents = 100 }) {
  const startsAt = new Date(NOW.getTime() + days * DAY_IN_MILLISECONDS + hours * 60 * 60 * 1000);
  return calculateRefund({ amountCents, startsAt, now: NOW });
}

describe('refund policy', () => {
  it('refunds 100% exactly seven days before the event', () => {
    assert.equal(refundAt({ days: 7, amountCents: 101 }), 101);
  });

  it('refunds 50% six days and 23 hours before the event', () => {
    assert.equal(refundAt({ days: 6, hours: 23, amountCents: 101 }), 50);
  });

  it('refunds 50% exactly two days before the event', () => {
    assert.equal(refundAt({ days: 2, amountCents: 101 }), 50);
  });

  it('refunds 0% one day and 23 hours before the event', () => {
    assert.equal(refundAt({ days: 1, hours: 23, amountCents: 101 }), 0);
  });

  it('uses integer cents and floors half refunds for odd amounts', () => {
    assert.equal(refundAt({ days: 2, amountCents: 5 }), 2);
    assert.equal(refundAt({ days: 2, amountCents: 1 }), 0);
    assert.equal(refundAt({ days: 2, amountCents: 0 }), 0);
  });

  it('rejects an event that has already started', () => {
    assert.throws(
      () => calculateRefund({
        amountCents: 100,
        startsAt: new Date(NOW.getTime() - 1),
        now: NOW,
      }),
      (error) => error instanceof DomainError && error.code === 'EVENT_STARTED',
    );
    assert.throws(
      () => calculateRefund({ amountCents: 100, startsAt: NOW, now: NOW }),
      (error) => error instanceof DomainError && error.code === 'EVENT_STARTED',
    );
  });

  it('rejects invalid event and current-time dates with VALIDATION', () => {
    for (const date of [
      undefined,
      null,
      '',
      'not-a-date',
      '2026-02-31T00:00:00.000Z',
      Symbol('invalid date'),
      Number.MAX_VALUE,
      new Date(Number.NaN),
    ]) {
      assert.throws(
        () => calculateRefund({ amountCents: 100, startsAt: date, now: NOW }),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
      assert.throws(
        () => calculateRefund({ amountCents: 100, startsAt: NOW, now: date }),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
    }
  });

  it('rejects invalid or unsafe monetary inputs with VALIDATION', () => {
    for (const amountCents of [-1, 1.5, '100', Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () => calculateRefund({ amountCents, startsAt: new Date(NOW.getTime() + DAY_IN_MILLISECONDS * 7), now: NOW }),
        (error) => error instanceof DomainError && error.code === 'VALIDATION',
      );
    }
  });
});

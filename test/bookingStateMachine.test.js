import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOKING_STATES,
  BOOKING_TRANSITIONS,
  assertTransition,
  canTransition,
} from '../src/domain/bookingStateMachine.js';
import { DomainError } from '../src/domain/errors.js';

describe('booking state machine', () => {
  it('allows every defined transition', () => {
    for (const [from, destinations] of Object.entries(BOOKING_TRANSITIONS)) {
      for (const to of destinations) {
        assert.equal(canTransition(from, to), true);
        assert.equal(assertTransition(from, to), true);
      }
    }
  });

  it('rejects every transition that is not explicitly allowed', () => {
    for (const from of BOOKING_STATES) {
      for (const to of BOOKING_STATES) {
        if (canTransition(from, to)) continue;
        assert.equal(canTransition(from, to), false);
        assert.throws(
          () => assertTransition(from, to),
          (error) => error instanceof DomainError && error.code === 'INVALID_TRANSITION',
        );
      }
    }
  });

  it('rejects unknown states', () => {
    assert.equal(canTransition('unknown', 'paid'), false);
    assert.throws(() => assertTransition('unknown', 'paid'), { code: 'INVALID_TRANSITION' });
    assert.throws(() => assertTransition('pending', 'unknown'), { code: 'INVALID_TRANSITION' });
  });

  it('rejects malformed states without mutating the booking', () => {
    const booking = { status: 'cancelled' };
    assert.throws(
      () => assertTransition(booking.status, 'paid'),
      (error) => error instanceof DomainError && error.code === 'INVALID_TRANSITION',
    );
    assert.equal(booking.status, 'cancelled');
    assert.throws(
      () => assertTransition(Symbol('pending'), 'paid'),
      (error) => error instanceof DomainError && error.code === 'INVALID_TRANSITION',
    );
  });
});

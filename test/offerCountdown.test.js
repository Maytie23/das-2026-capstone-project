import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createOfferCountdown } from '../public/js/offerCountdown.js';

describe('offer countdown', () => {
  it('refreshes on the server-provided expiry boundary and removes stale controls', () => {
    let callback;
    let clearedId;
    let now = Date.parse('2026-12-07T12:00:00.000Z');
    let ticks = [];
    let expired = 0;
    const countdown = createOfferCountdown({
      expiresAt: '2026-12-07T12:10:00.000Z',
      onTick: (seconds) => ticks.push(seconds),
      onExpire: () => {
        expired += 1;
      },
      setIntervalImpl: (tick) => {
        callback = tick;
        return 42;
      },
      clearIntervalImpl: (id) => {
        clearedId = id;
      },
      nowImpl: () => now,
    });

    callback();
    assert.equal(ticks.at(-1), 600);
    now = Date.parse('2026-12-07T12:10:00.000Z');
    callback();
    assert.equal(expired, 1);
    assert.equal(clearedId, 42);
    countdown.stop();
  });

  it('rejects an invalid server expiry timestamp', () => {
    assert.throws(
      () => createOfferCountdown({
        expiresAt: 'not-a-date',
        onTick: () => {},
        onExpire: () => {},
        setIntervalImpl: () => 1,
      }),
      /valid timestamp/,
    );
  });
});

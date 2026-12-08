import { remainingSeconds } from './ui.js';

export function createOfferCountdown({
  expiresAt,
  onTick,
  onExpire,
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
  nowImpl = Date.now,
}) {
  const deadline = Date.parse(expiresAt);
  if (!Number.isFinite(deadline)) {
    throw new TypeError('Offer expiresAt must be a valid timestamp');
  }

  const tick = () => {
    const seconds = remainingSeconds(deadline, nowImpl());
    if (seconds === 0) {
      clearIntervalImpl(intervalId);
      intervalId = null;
      onExpire();
      return;
    }
    onTick(seconds);
  };

  let intervalId = setIntervalImpl(tick, 1000);
  return {
    stop() {
      if (intervalId !== null) {
        clearIntervalImpl(intervalId);
        intervalId = null;
      }
    },
  };
}

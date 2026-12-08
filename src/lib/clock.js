export function createClock({ now = () => new Date() } = {}) {
  if (typeof now !== 'function') {
    throw new TypeError('now must be a function');
  }

  return Object.freeze({
    now() {
      const current = now();
      if (!(current instanceof Date) || !Number.isFinite(current.getTime())) {
        throw new RangeError('Clock returned an invalid date');
      }
      return new Date(current.getTime());
    },
  });
}

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mockEvents } from '../public/js/mockData.js';

const originalMockEvents = structuredClone(mockEvents);

after(() => {
  const observedOriginalEvents = structuredClone(
    mockEvents.slice(0, originalMockEvents.length),
  );

  try {
    assert.deepEqual(
      observedOriginalEvents,
      originalMockEvents,
      'tests must not mutate original mock events',
    );
  } finally {
    mockEvents.splice(
      0,
      mockEvents.length,
      ...structuredClone(originalMockEvents),
    );
  }

  assert.deepEqual(
    mockEvents,
    originalMockEvents,
    'original mock events must be restored after the suite',
  );
});

const tieEvents = [
  {
    id: 'tie-id-b',
    title: 'Tie Alpha',
    city: 'Tie City',
    venue: 'Tie Hall',
    startsAt: '2026-12-05T17:00:00Z',
    status: 'published',
    tiers: [{ id: 'tie-b', priceCents: 500000, capacity: 10, sold: 4, seatsLeft: 6 }],
  },
  {
    id: 'tie-id-a',
    title: 'Tie Alpha',
    city: 'Tie City',
    venue: 'Tie Hall',
    startsAt: '2026-12-05T17:00:00Z',
    status: 'published',
    tiers: [{ id: 'tie-a', priceCents: 500000, capacity: 10, sold: 4, seatsLeft: 6 }],
  },
  {
    id: 'tie-title',
    title: 'Tie Zulu',
    city: 'Tie City',
    venue: 'Tie Hall',
    startsAt: '2026-12-05T17:00:00Z',
    status: 'published',
    tiers: [{ id: 'tie-z', priceCents: 500000, capacity: 10, sold: 4, seatsLeft: 6 }],
  },
];

function filterFixture(id, title, { city = 'Lagos', startsAt = '2026-12-15T12:00:00Z', priceCents = 400000, capacity = 10, sold = 0 } = {}) {
  return {
    id,
    title,
    city,
    venue: 'Grand Hall',
    startsAt,
    status: 'published',
    tiers: [{ id: `${id}-tier`, priceCents, capacity, sold, seatsLeft: capacity - sold }],
  };
}

const combinedFilterEvents = [
  filterFixture('filter-match', 'Discovery Session'),
  filterFixture('filter-text', 'Unrelated Session'),
  filterFixture('filter-city', 'Discovery in Abuja', { city: 'Abuja' }),
  filterFixture('filter-from', 'Discovery Before Range', { startsAt: '2026-12-09T12:00:00Z' }),
  filterFixture('filter-to', 'Discovery After Range', { startsAt: '2026-12-21T12:00:00Z' }),
  filterFixture('filter-price', 'Discovery Too Expensive', { priceCents: 600000 }),
  filterFixture('filter-availability', 'Discovery Sold Out', { capacity: 10, sold: 10 }),
];

mockEvents.push(...tieEvents);
const mockEventsWithFixtures = structuredClone(mockEvents);
const { listEvents } = await import('../public/js/api.js');

function assertMockEventsUnchanged() {
  assert.deepEqual(mockEvents, mockEventsWithFixtures);
  assert.deepEqual(mockEvents.slice(0, originalMockEvents.length), originalMockEvents);
}

async function assertValidation(options) {
  await assert.rejects(
    listEvents(options),
    (error) => error.status === 400 && error.code === 'VALIDATION',
  );
}

describe('mock event API discovery', () => {
  it('filters inclusive ISO boundaries and includes the whole date-only end day', async () => {
    const [exactBoundary, dateOnlyEnd] = await Promise.all([
      listEvents({ from: '2026-12-05T17:00:00Z', to: '2026-12-05T17:00:00Z' }),
      listEvents({ to: '2026-12-05' }),
    ]);

    assert.ok(exactBoundary.events.some((event) => event.id === 'evt-lagos-tech'));
    assert.ok(dateOnlyEnd.events.some((event) => event.id === 'evt-lagos-tech'));
    assert.ok(!dateOnlyEnd.events.some((event) => event.id === 'evt-abuja-jazz'));
  });

  it('rejects malformed dates and invalid date ranges', async () => {
    await Promise.all([
      assertValidation({ from: 'not-a-date' }),
      assertValidation({ to: '2026-02-30' }),
      assertValidation({ from: '2026-12-06', to: '2026-12-05' }),
    ]);
  });

  it('rejects negative, fractional, and unsafe maximum prices', async () => {
    await Promise.all([
      assertValidation({ maxPriceCents: -1 }),
      assertValidation({ maxPriceCents: 12.5 }),
      assertValidation({ maxPriceCents: Number.MAX_SAFE_INTEGER + 1 }),
    ]);
  });

  it('rejects unsupported sort values rather than silently sorting by date', async () => {
    await Promise.all([
      assertValidation({ sort: 'random' }),
      assertValidation({ sort: 'constructor' }),
    ]);
  });

  it('sorts equal dates, prices, and availability by title then id', async () => {
    const results = await Promise.all(['date', 'price', 'availability'].map((sort) => listEvents({ q: 'Tie ', sort })));
    const sortedLists = await Promise.all(['date', 'price', 'availability'].map((sort) => listEvents({ sort })));
    const expected = ['tie-id-a', 'tie-id-b', 'tie-title'];

    for (const result of results) {
      assert.deepEqual(result.events.map((event) => event.id), expected);
    }
    assert.deepEqual(
      sortedLists[0].events.slice(0, 4).map((event) => event.id),
      ['evt-lagos-tech', ...expected],
    );
    assert.deepEqual(
      sortedLists[1].events.slice(0, 5).map((event) => event.id),
      ['evt-ibadan-food', 'evt-lagos-tech', ...expected],
    );
    assert.deepEqual(
      sortedLists[2].events.slice(0, 4).map((event) => event.id),
      ['evt-ibadan-food', 'evt-abuja-jazz', 'evt-lagos-tech', expected[0]],
    );
    assertMockEventsUnchanged();
  });

  it('preserves venue search and the availability filter', async () => {
    const [venueMatches, availableMatches, allMatches] = await Promise.all([
      listEvents({ q: 'hilton' }),
      listEvents({ q: 'Sold Out', onlyAvailable: true }),
      listEvents({ q: 'Sold Out', onlyAvailable: false }),
    ]);

    assert.deepEqual(venueMatches.events.map((event) => event.id), ['evt-abuja-jazz']);
    assert.deepEqual(availableMatches.events, []);
    assert.deepEqual(allMatches.events.map((event) => event.id), ['evt-pharcyde-sold-out']);
  });

  it('combines text, city, date, price, and availability filters', async () => {
    const { events } = await listEvents({
      q: 'tech',
      city: 'lAgOs',
      from: '2026-12-05',
      to: '2026-12-05',
      maxPriceCents: 500000,
      onlyAvailable: true,
      sort: 'price',
    });

    assert.deepEqual(events.map((event) => event.id), ['evt-lagos-tech']);

    const originalLength = mockEvents.length;
    mockEvents.push(...combinedFilterEvents);
    try {
      const { listEvents: listCombinedEvents } = await import('../public/js/api.js?combined-filter-test');
      const isolated = await listCombinedEvents({
        q: 'Discovery',
        city: 'Lagos',
        from: '2026-12-10',
        to: '2026-12-20',
        maxPriceCents: 500000,
        onlyAvailable: true,
        sort: 'price',
      });

      assert.deepEqual(isolated.events.map((event) => event.id), ['filter-match']);
    } finally {
      mockEvents.splice(originalLength);
    }

    assertMockEventsUnchanged();
  });
});

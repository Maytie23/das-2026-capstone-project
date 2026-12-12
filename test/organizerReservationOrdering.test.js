import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { ensureTestOrganizer } from './repositoryFixtures.js';

async function reservationOrder(repository) {
  await ensureTestOrganizer(repository, 'organizer-1');
  await repository.insertEvent({
    id: 'event-1',
    organizerId: 'organizer-1',
    title: 'Event',
    city: 'Lagos',
    venue: 'Hall',
    startsAt: '2027-01-20T12:00:00.000Z',
    status: 'published',
  });
  await repository.insertTier({
    id: 'tier-1',
    eventId: 'event-1',
    name: 'General',
    priceCents: 1000,
    capacity: 10,
    sold: 0,
  });

  let now = Date.parse('2026-12-10T12:00:00.000Z');
  const addBooking = async (reference) => {
    await repository.insertBooking({
      id: `id-${reference}`,
      reference,
      userId: `attendee-${reference}`,
      eventId: 'event-1',
      tierId: 'tier-1',
      quantity: 1,
      amountCents: 1000,
      status: 'paid',
      createdAt: new Date(now).toISOString(),
    });
  };

  await addBooking('BOOK-MID');
  now -= 60 * 60 * 1000;
  await addBooking('BOOK-Z');
  await addBooking('BOOK-A');
  now += 2 * 60 * 60 * 1000;
  await addBooking('BOOK-LATEST');

  return (await repository.listBookingsForOrganizer('organizer-1')).map((booking) => booking.reference);
}

describe('organizer reservation ordering', () => {
  it('uses timestamp descending then reference ascending in memory and SQLite after clock rollback', async () => {
    const memory = createMemoryRepository();
    const sqlite = createSqliteRepository();
    try {
      const expected = ['BOOK-LATEST', 'BOOK-MID', 'BOOK-A', 'BOOK-Z'];
      assert.deepEqual(await reservationOrder(memory), expected);
      assert.deepEqual(await reservationOrder(sqlite), expected);
    } finally {
      sqlite.close();
    }
  });
});

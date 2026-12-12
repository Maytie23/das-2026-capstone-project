import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/connection.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createWaitlistService } from '../src/services/waitlistService.js';
import { createEventService } from '../src/services/eventService.js';
import { createMaintenanceJob } from '../src/jobs/maintenance.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { ensureTestOrganizer } from './repositoryFixtures.js';

const CREATED = new Date('2026-12-07T12:00:00.000Z');

const REPOSITORIES = {
  memory: () => ({ repository: createMemoryRepository(), db: undefined }),
  sqlite: () => {
    const db = openDatabase();
    return { repository: createSqliteRepository({ db }), db };
  },
};

async function setup(makeRepository, now = () => new Date(CREATED), capacity = 3) {
  const { repository } = makeRepository();
  await ensureTestOrganizer(repository);
  const gateway = createMockPaymentGateway();
  const events = createEventService({ repository });
  const bookings = createBookingService({ repository, paymentGateway: gateway, now });
  const waitlist = createWaitlistService({ repository, now });
  const event = await events.createEvent('org-1', {
    title: 'Waitlist Event',
    city: 'Lagos',
    startsAt: '2026-12-08T12:00:00.000Z',
  });
  const tier = await events.addTier('org-1', event.id, {
    name: 'General',
    priceCents: 500,
    capacity,
  });
  await events.publishEvent('org-1', event.id);
  return { repository, gateway, events, bookings, waitlist, event, tier };
}

async function sellOut(state, quantity = 3) {
  return state.bookings.book('sold-out-owner', { tierId: state.tier.id, quantity });
}

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`waitlist and timed offers (${name} repository)`, () => {
    it('throws NOT_FOUND for an unknown waitlist tier', async () => {
      const state = await setup(makeRepository);
      try {
        await assert.rejects(
          state.waitlist.join('ada', 'missing-tier', { quantity: 1 }),
          { code: 'NOT_FOUND' },
        );
      } finally {
        state.repository.close();
      }
    });

    it('never skips a FIFO head whose quantity exceeds available seats', async () => {
      const state = await setup(makeRepository);
      try {
        await state.bookings.book('seller-one', { tierId: state.tier.id, quantity: 1 });
        await state.bookings.book('seller-two', { tierId: state.tier.id, quantity: 1 });
        const sellerThree = await state.bookings.book('seller-three', { tierId: state.tier.id, quantity: 1 });
        await state.waitlist.join('ada', state.tier.id, { quantity: 2 });
        await state.waitlist.join('bayo', state.tier.id, { quantity: 1 });
        await state.bookings.cancel('seller-three', sellerThree.reference);

        const ada = await state.waitlist.listMine('ada');
        assert.equal(ada.offers.length, 0);
        assert.equal(ada.entries[0].status, 'waiting');

        const bayo = await state.waitlist.listMine('bayo');
        assert.equal(bayo.offers.length, 0);
      } finally {
        state.repository.close();
      }
    });

    it('allows joining only when no seats remain, regardless of requested quantity', async () => {
      const state = await setup(makeRepository);
      try {
        await assert.rejects(
          state.waitlist.join('available-user', state.tier.id, { quantity: 1 }),
          { code: 'NOT_SOLD_OUT' },
        );

        await state.bookings.book('seller-one', { tierId: state.tier.id, quantity: 2 });
        await assert.rejects(
          state.waitlist.join('partial-user', state.tier.id, { quantity: 2 }),
          { code: 'NOT_SOLD_OUT' },
        );

        await state.bookings.book('seller-two', { tierId: state.tier.id, quantity: 1 });
        const entry = await state.waitlist.join('sold-out-user', state.tier.id, { quantity: 2 });
        assert.equal(entry.status, 'waiting');
        assert.equal(entry.quantity, 2);
      } finally {
        state.repository.close();
      }
    });

    it('rejects joining while active offers reserve all seats that have not been sold', async () => {
      const state = await setup(makeRepository);
      try {
        const seller = await sellOut(state);
        await state.waitlist.join('offer-recipient', state.tier.id, { quantity: 3 });
        await state.bookings.cancel('sold-out-owner', seller.reference);

        const tier = await state.repository.findTier(state.tier.id);
        assert.equal(tier.sold, 0);
        assert.equal(tier.offeredQuantity, tier.capacity);
        await assert.rejects(
          state.waitlist.join('late-attendee', state.tier.id, { quantity: 1 }),
          { code: 'NOT_SOLD_OUT' },
        );
      } finally {
        state.repository.close();
      }
    });

    it('accepts quantity 10 on a completely sold-out tier', async () => {
      const state = await setup(makeRepository);
      try {
        await sellOut(state);
        const entry = await state.waitlist.join('ada', state.tier.id, { quantity: 10 });
        assert.equal(entry.status, 'waiting');
        assert.equal(entry.quantity, 10);
      } finally {
        state.repository.close();
      }
    });

    it('does not allow one attendee to leave another attendee waitlist entry', async () => {
      const state = await setup(makeRepository);
      try {
        await sellOut(state);
        const adaEntry = await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        await assert.rejects(
          state.waitlist.leave('bayo', adaEntry.id),
          { code: 'FORBIDDEN' },
        );
      } finally {
        state.repository.close();
      }
    });

    it('joins sold-out tiers in FIFO, rejects duplicates and available tiers, and supports leave', async () => {
      const state = await setup(makeRepository);
      try {
        await sellOut(state);
        const first = await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        const second = await state.waitlist.join('bayo', state.tier.id, { quantity: 2 });
        assert.equal(first.status, 'waiting');
        assert.equal(first.position, 1);
        assert.equal(second.position, 2);

        await assert.rejects(
          state.waitlist.join('ada', state.tier.id, { quantity: 1 }),
          { code: 'ALREADY_ON_WAITLIST' },
        );
        await state.waitlist.leave('ada', first.id);
        const mine = await state.waitlist.listMine('ada');
        assert.equal(mine.entries[0].status, 'left');

        const secondTier = await state.events.addTier('org-1', state.event.id, {
          name: 'Available',
          priceCents: 100,
          capacity: 2,
        });
        await assert.rejects(
          state.waitlist.join('ada', secondTier.id, { quantity: 1 }),
          { code: 'NOT_SOLD_OUT' },
        );
        for (const quantity of [0, 11, 1.5, '2']) {
          await assert.rejects(
            state.waitlist.join('ada', state.tier.id, { quantity }),
            { code: 'VALIDATION' },
          );
        }
      } finally {
        state.repository.close();
      }
    });

    it('creates offers after seat release, strictly FIFO, reserves offered seats, and accepts once', async () => {
      const state = await setup(makeRepository);
      try {
        const seller = await sellOut(state);
        await state.waitlist.join('ada', state.tier.id, { quantity: 2 });
        await state.waitlist.join('bayo', state.tier.id, { quantity: 1 });

        await state.bookings.cancel('sold-out-owner', seller.reference);
        const mineAda = await state.waitlist.listMine('ada');
        assert.equal(mineAda.entries[0].status, 'offered');
        assert.equal(mineAda.offers[0].quantity, 2);
        await assert.rejects(
          state.waitlist.leave('ada', mineAda.entries[0].id),
          { code: 'INVALID_TRANSITION' },
        );
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        assert.equal((await state.repository.findTier(state.tier.id)).offeredQuantity, 3);
        assert.equal((await state.repository.findTier(state.tier.id)).capacity -
          (await state.repository.findTier(state.tier.id)).sold -
          (await state.repository.findTier(state.tier.id)).offeredQuantity, 0);

        await assert.rejects(
          state.waitlist.accept('bayo', mineAda.offers[0].id),
          { code: 'FORBIDDEN' },
        );
        const firstAccept = await state.waitlist.accept('ada', mineAda.offers[0].id);
        assert.equal(firstAccept.status, 'pending');
        assert.equal(firstAccept.quantity, 2);
        assert.equal((await state.repository.findTier(state.tier.id)).offeredQuantity, 1);
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 2);
        await assert.rejects(
          state.waitlist.accept('ada', mineAda.offers[0].id),
          { code: 'INVALID_TRANSITION' },
        );
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 2);
      } finally {
        state.repository.close();
      }
    });

    it('expires offers at 10 minutes, releases exactly once, and advances FIFO', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value), 1);
      try {
        const seller = await sellOut(state, 1);
        await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        await state.waitlist.join('bayo', state.tier.id, { quantity: 1 });
        await state.bookings.cancel('sold-out-owner', seller.reference);

        const ada = await state.waitlist.listMine('ada');
        assert.equal(ada.offers.length, 1);
        const adaOffer = ada.offers[0];

        clock.value = new Date(Date.parse(adaOffer.offersAt ?? adaOffer.offeredAt));
        clock.value = new Date(Date.parse(adaOffer.expiresAt) - 1);
        const maintenance = createMaintenanceJob({ bookingService: state.bookings, now: () => new Date(clock.value) });
        await maintenance.run();
        assert.equal((await state.repository.findTier(state.tier.id)).offeredQuantity, 1);

        clock.value = new Date(Date.parse(adaOffer.expiresAt));
        await maintenance.run();
        assert.equal((await state.repository.findTier(state.tier.id)).offeredQuantity, 1);
        await assert.rejects(
          state.waitlist.accept('ada', adaOffer.id),
          { code: 'OFFER_EXPIRED' },
        );
        const bayo = await state.waitlist.listMine('bayo');
        assert.equal(bayo.offers.length, 1);
        assert.equal(bayo.offers[0].status, 'active');
      } finally {
        state.repository.close();
      }
    });

    it('declines and advances, and concurrent acceptance creates only one pending booking', async () => {
      const state = await setup(makeRepository);
      try {
        const seller = await sellOut(state);
        await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        await state.waitlist.join('bayo', state.tier.id, { quantity: 1 });
        await state.bookings.cancel('sold-out-owner', seller.reference);
        const ada = await state.waitlist.listMine('ada');
        const offer = ada.offers[0];

        await state.waitlist.decline('ada', offer.id);
        const bayo = await state.waitlist.listMine('bayo');
        assert.equal(bayo.offers[0].status, 'active');
        const bayoOffer = bayo.offers[0];

        const results = await Promise.allSettled([
          state.waitlist.accept('bayo', bayoOffer.id),
          state.waitlist.accept('bayo', bayoOffer.id),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
        const saved = await state.repository.listBookingsForUser('bayo');
        assert.equal(saved.filter((booking) => booking.tierId === state.tier.id).length, 1);
        assert.equal(saved[0].status, 'pending');
        assert.equal(saved[0].quantity, 1);
      } finally {
        state.repository.close();
      }
    });

    it('advances FIFO independently for multiple tiers expiring in one maintenance run', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value), 1);
      try {
        const tierTwo = await state.events.addTier('org-1', state.event.id, {
          name: 'Second',
          priceCents: 600,
          capacity: 1,
        });

        const sellerOne = await state.bookings.book('seller-one', {
          tierId: state.tier.id,
          quantity: 1,
        });
        const sellerTwo = await state.bookings.book('seller-two', {
          tierId: tierTwo.id,
          quantity: 1,
        });
        await state.waitlist.join('ada-1', state.tier.id, { quantity: 1 });
        await state.waitlist.join('bayo-1', state.tier.id, { quantity: 1 });
        await state.waitlist.join('ada-2', tierTwo.id, { quantity: 1 });
        await state.waitlist.join('bayo-2', tierTwo.id, { quantity: 1 });

        await state.bookings.cancel('seller-one', sellerOne.reference);
        await state.bookings.cancel('seller-two', sellerTwo.reference);
        const maintenance = createMaintenanceJob({
          bookingService: state.bookings,
          now: () => new Date(clock.value),
        });

        const adaOne = await state.waitlist.listMine('ada-1');
        const adaTwo = await state.waitlist.listMine('ada-2');
        assert.equal(adaOne.offers.length, 1);
        assert.equal(adaTwo.offers.length, 1);

        clock.value = new Date(Date.parse(adaOne.offers[0].expiresAt));
        await maintenance.run();

        const bayoOne = await state.waitlist.listMine('bayo-1');
        const bayoTwo = await state.waitlist.listMine('bayo-2');
        assert.equal(bayoOne.offers.length, 1);
        assert.equal(bayoOne.offers[0].status, 'active');
        assert.equal(bayoTwo.offers.length, 1);
        assert.equal(bayoTwo.offers[0].status, 'active');
      } finally {
        state.repository.close();
      }
    });

    it('rejects acceptance atomically after the event is unpublished', async () => {
      const state = await setup(makeRepository);
      try {
        const seller = await sellOut(state);
        await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        await state.bookings.cancel('sold-out-owner', seller.reference);
        const ada = await state.waitlist.listMine('ada');
        const offer = ada.offers[0];

        await state.events.unpublishEvent('org-1', state.event.id);
        await assert.rejects(
          state.waitlist.accept('ada', offer.id),
          { code: 'INVALID_STATE' },
        );
        const savedOffer = await state.repository.findWaitlistOffer(offer.id);
        assert.equal(savedOffer.status, 'active');
        assert.equal((await state.repository.findTier(state.tier.id)).sold, 0);
        assert.equal((await state.repository.findTier(state.tier.id)).offeredQuantity, 1);
        assert.equal((await state.repository.findTier(state.tier.id)).capacity -
          (await state.repository.findTier(state.tier.id)).sold -
          (await state.repository.findTier(state.tier.id)).offeredQuantity, 2);
      } finally {
        state.repository.close();
      }
    });

    it('allows concurrent joins by the same attendee to create only one active entry', async () => {
      const state = await setup(makeRepository);
      try {
        await sellOut(state);
        const results = await Promise.allSettled([
          state.waitlist.join('ada', state.tier.id, { quantity: 1 }),
          state.waitlist.join('ada', state.tier.id, { quantity: 1 }),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
        const mine = await state.waitlist.listMine('ada');
        assert.equal(mine.entries.filter((entry) => entry.status === 'waiting').length, 1);
      } finally {
        state.repository.close();
      }
    });

    it('acceptance versus expiry produces one winner', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value));
      try {
        const seller = await sellOut(state);
        await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        await state.bookings.cancel('sold-out-owner', seller.reference);
        const ada = await state.waitlist.listMine('ada');
        const offer = ada.offers[0];

        clock.value = new Date(Date.parse(offer.expiresAt));
        const results = await Promise.allSettled([
          state.waitlist.accept('ada', offer.id),
          state.waitlist.accept('ada', offer.id),
        ]);
        assert.ok(results.every((result) =>
          result.status === 'rejected'
          && (result.reason.code === 'OFFER_EXPIRED' || result.reason.code === 'INVALID_TRANSITION')));
        assert.equal((await state.repository.findTier(state.tier.id)).offeredQuantity, 0);
      } finally {
        state.repository.close();
      }
    });

    it('expired and declined entries are removed and can rejoin only when no active duplicate exists', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value));
      try {
        const seller = await sellOut(state);
        await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        await state.bookings.cancel('sold-out-owner', seller.reference);
        const ada = await state.waitlist.listMine('ada');
        await state.waitlist.decline('ada', ada.offers[0].id);

        await sellOut(state);
        const rejoined = await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        assert.equal(rejoined.status, 'waiting');
        await assert.rejects(
          state.waitlist.join('ada', state.tier.id, { quantity: 1 }),
          { code: 'ALREADY_ON_WAITLIST' },
        );
      } finally {
        state.repository.close();
      }
    });

    it('concurrent maintenance executions cannot create duplicate offers', async () => {
      const clock = { value: new Date(CREATED) };
      const state = await setup(makeRepository, () => new Date(clock.value), 1);
      try {
        const seller = await sellOut(state, 1);
        await state.waitlist.join('ada', state.tier.id, { quantity: 1 });
        await state.waitlist.join('bayo', state.tier.id, { quantity: 1 });
        await state.bookings.cancel('sold-out-owner', seller.reference);

        const ada = await state.waitlist.listMine('ada');
        const maintenance = createMaintenanceJob({
          bookingService: state.bookings,
          now: () => new Date(clock.value),
        });
        const [first, second] = await Promise.all([maintenance.run(), maintenance.run()]);
        const totalRuns = first.length + second.length;
        assert.ok(totalRuns <= 1);
        const mineAda = await state.waitlist.listMine('ada');
        assert.equal(mineAda.offers.filter((offer) => offer.status === 'active').length, 1);
      } finally {
        state.repository.close();
      }
    });

    it('concurrent seat releases create only one offer for the same inventory', async () => {
      const state = await setup(makeRepository);
      try {
        const seller = await sellOut(state);
        await state.waitlist.join('ada', state.tier.id, { quantity: 1 });

        const results = await Promise.allSettled([
          state.bookings.cancel('sold-out-owner', seller.reference),
          state.bookings.cancel('sold-out-owner', seller.reference),
        ]);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
        const mine = await state.waitlist.listMine('ada');
        assert.equal(mine.offers.filter((offer) => offer.status === 'active').length, 1);
        assert.equal((await state.repository.findTier(state.tier.id)).offeredQuantity, 1);
      } finally {
        state.repository.close();
      }
    });
  });
}

import { newId, referenceCode } from '../domain/ids.js';
import { validateWaitlistQuantity, WAITLIST_OFFER_WINDOW_MS } from '../domain/waitlistPolicy.js';
import { DomainError } from '../domain/errors.js';

const copy = (record) => (record === undefined ? undefined : structuredClone(record));

export function createMemoryRepository() {
  const users = new Map(); // userId -> user
  const events = new Map(); // eventId -> event
  const staffAssignments = new Set();
  const tiers = new Map(); // tierId -> tier
  const bookings = new Map(); // reference -> booking  (O(1) lookup by reference)
  const waitlistEntries = new Map();
  const waitlistOffers = new Map();
  let waitlistPosition = 0;

  function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (bookings.has(reference));
    return reference;
  }

  function offerNextForTier(tierId, now) {
    const tier = tiers.get(tierId);
    if (!tier) return [];
    const created = [];
    while (true) {
      const available = tier.capacity - tier.sold - (tier.offeredQuantity ?? 0);
      if (available <= 0) break;
      const head = [...waitlistEntries.values()]
        .filter((entry) => entry.tierId === tierId && entry.status === 'waiting')
        .sort((a, b) => a.position - b.position)[0];
      if (!head || head.quantity > available) break;
      const offeredAt = new Date(now instanceof Date ? now : new Date(now)).toISOString();
      const expiresAt = new Date(Date.parse(offeredAt) + WAITLIST_OFFER_WINDOW_MS).toISOString();
      const offer = {
        id: newId(),
        entryId: head.id,
        tierId,
        userId: head.userId,
        quantity: head.quantity,
        status: 'active',
        offeredAt,
        expiresAt,
      };
      waitlistOffers.set(offer.id, copy(offer));
      waitlistEntries.set(head.id, copy({ ...head, status: 'offered' }));
      tier.offeredQuantity = (tier.offeredQuantity ?? 0) + head.quantity;
      created.push(copy(offer));
    }
    return created;
  }

  return {
    async insertUser(user) {
      if ([...users.values()].some((existing) => existing.email === user.email)) {
        throw new Error('UNIQUE constraint failed: users.email');
      }
      users.set(user.id, copy(user));
      return copy(user);
    },
    async findUserByEmail(email) {
      return copy([...users.values()].find((user) => user.email === email));
    },
    async findUserById(id) {
      return copy(users.get(id));
    },

    async insertEvent(event) {
      const organizer = users.get(event.organizerId);
      if (!organizer) throw new DomainError('UNAUTHENTICATED', 'Organizer account is no longer available');
      if (organizer.role !== 'organizer') {
        throw new DomainError('FORBIDDEN', 'Only organizer accounts can create events');
      }
      events.set(event.id, copy(event));
      return copy(event);
    },
    async findEvent(id) {
      return copy(events.get(id));
    },
    async updateEvent(event) {
      events.set(event.id, copy(event));
      return copy(event);
    },
    async listEvents() {
      return [...events.values()].map(copy);
    },
    async listEventsByOrganizer(organizerId) {
      return [...events.values()].filter((event) => event.organizerId === organizerId).map(copy);
    },
    async assignStaffToEvent(eventId, staffUserId) {
      const key = `${eventId}\u0000${staffUserId}`;
      if (staffAssignments.has(key)) return false;
      staffAssignments.add(key);
      return true;
    },
    async removeStaffAssignment(eventId, staffUserId) {
      return staffAssignments.delete(`${eventId}\u0000${staffUserId}`);
    },
    async isStaffAssignedToEvent(eventId, staffUserId) {
      return staffAssignments.has(`${eventId}\u0000${staffUserId}`);
    },

    async insertTier(tier) {
      tiers.set(tier.id, copy({ ...tier, offeredQuantity: tier.offeredQuantity ?? 0 }));
      return copy(tier);
    },
    async findTier(id) {
      return copy(tiers.get(id));
    },
    async updateTier(tier) {
      tiers.set(tier.id, copy(tier));
      return copy(tier);
    },
    async listTiersForEvent(eventId) {
      return [...tiers.values()].filter((tier) => tier.eventId === eventId).map(copy);
    },

    // The same contract as sqlite.js: check and take the seats in one step.
    // There is no `await` between the check and the change, and JavaScript
    // runs one piece of code at a time, so no other request can get in between.
    async reserveSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold + (tier.offeredQuantity ?? 0) + quantity > tier.capacity) return false;
      tier.sold += quantity;
      return true;
    },
    async releaseSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold < quantity) return false;
      tier.sold -= quantity;
      return true;
    },

    // There is no await between reserving seats and saving the booking.
    async reserveSeatsAndInsertBooking(booking) {
      const tier = tiers.get(booking.tierId);
      if (!tier || tier.sold + (tier.offeredQuantity ?? 0) + booking.quantity > tier.capacity) return undefined;
      const saved = copy(booking);
      tier.sold += booking.quantity;
      bookings.set(booking.reference, saved);
      return copy(saved);
    },

    async insertBooking(booking) {
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async findBookingByReference(reference) {
      return copy(bookings.get(reference));
    },
    async listBookingsForUser(userId) {
      // Newest first, the same order as sqlite.js.
      return [...bookings.values()].filter((booking) => booking.userId === userId).reverse().map(copy);
    },
    async listBookingsForOrganizer(organizerId) {
      const eventIds = new Set(
        [...events.values()]
          .filter((event) => event.organizerId === organizerId)
          .map((event) => event.id),
      );
      return [...bookings.values()]
        .filter((booking) => eventIds.has(booking.eventId))
        .sort((a, b) => {
          if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
          if (a.reference !== b.reference) return a.reference < b.reference ? -1 : 1;
          return 0;
        })
        .map(copy);
    },
    async updateBooking(booking) {
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async checkInBooking(reference, eventId, checkedInAt) {
      const existing = bookings.get(reference);
      const eligible = existing
        && existing.eventId === eventId
        && existing.status === 'paid'
        && existing.checkedInAt == null
        && existing.cancelledAt == null
        && existing.expiredAt == null
        && existing.refundedAt == null
        && existing.refundGatewayRefundId == null
        && existing.refundGatewaySucceededAt == null;
      if (!eligible) return { checkedIn: false, booking: copy(existing) };

      const saved = copy({ ...existing, status: 'checked_in', checkedInAt });
      bookings.set(reference, saved);
      return { checkedIn: true, booking: copy(saved) };
    },
    async joinWaitlist(tierId, userId, quantity, createdAt) {
      validateWaitlistQuantity(quantity);
      const tier = tiers.get(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      if (tier.sold < tier.capacity) {
        throw new DomainError('NOT_SOLD_OUT', 'Seats are still available, so book instead');
      }
      const duplicate = [...waitlistEntries.values()].some(
        (entry) => entry.tierId === tierId && entry.userId === userId
          && (entry.status === 'waiting' || entry.status === 'offered'),
      );
      if (duplicate) {
        throw new DomainError('ALREADY_ON_WAITLIST', 'You already have an active waitlist entry');
      }
      waitlistPosition += 1;
      const entry = {
        id: newId(),
        tierId,
        userId,
        quantity,
        status: 'waiting',
        position: waitlistPosition,
        createdAt,
      };
      waitlistEntries.set(entry.id, copy(entry));
      return copy(entry);
    },
    async leaveWaitlist(entryId, userId) {
      const entry = waitlistEntries.get(entryId);
      if (!entry) return undefined;
      if (entry.userId !== userId) {
        throw new DomainError('FORBIDDEN', 'You cannot remove another attendee waitlist entry');
      }
      if (entry.status !== 'waiting') {
        throw new DomainError('INVALID_TRANSITION', 'An offered or inactive waitlist entry cannot be removed');
      }
      waitlistEntries.set(entryId, copy({ ...entry, status: 'left' }));
      return copy(waitlistEntries.get(entryId));
    },
    async listWaitlistForUser(userId) {
      const entries = [...waitlistEntries.values()]
        .filter((entry) => entry.userId === userId)
        .sort((a, b) => a.position - b.position)
        .map(copy);
      const offers = [...waitlistOffers.values()]
        .filter((offer) => offer.userId === userId)
        .sort((a, b) => a.offeredAt.localeCompare(b.offeredAt))
        .map(copy);
      return { entries, offers };
    },
    async findWaitlistOffer(offerId) {
      return copy(waitlistOffers.get(offerId));
    },
    async expireWaitlistOffersAndAdvance(now) {
      const nowTime = new Date(now instanceof Date ? now : new Date(now)).getTime();
      if (!Number.isFinite(nowTime)) throw new Error('Invalid offer expiry time');
      const affectedTiers = new Set();
      for (const offer of [...waitlistOffers.values()]) {
        if (offer.status !== 'active' || nowTime < Date.parse(offer.expiresAt)) continue;
        const tier = tiers.get(offer.tierId);
        if (tier) tier.offeredQuantity = Math.max(0, tier.offeredQuantity - offer.quantity);
        waitlistOffers.set(offer.id, copy({ ...offer, status: 'expired' }));
        const entry = waitlistEntries.get(offer.entryId);
        if (entry) waitlistEntries.set(entry.id, copy({ ...entry, status: 'expired' }));
        affectedTiers.add(offer.tierId);
      }
      const advanced = [];
      for (const tierId of affectedTiers) advanced.push(...offerNextForTier(tierId, new Date(nowTime)));
      return advanced;
    },
    async declineWaitlistOffer(offerId, userId, now) {
      const offer = waitlistOffers.get(offerId);
      if (!offer) return undefined;
      if (offer.userId !== userId) {
        throw new DomainError('FORBIDDEN', 'You cannot decline another attendee offer');
      }
      const nowTime = new Date(now instanceof Date ? now : new Date(now)).getTime();
      if (offer.status !== 'active' || nowTime >= Date.parse(offer.expiresAt)) {
        await this.expireWaitlistOffersAndAdvance(new Date(nowTime));
        throw new DomainError('OFFER_EXPIRED', 'The offer has expired');
      }
      const tier = tiers.get(offer.tierId);
      if (tier) tier.offeredQuantity = Math.max(0, tier.offeredQuantity - offer.quantity);
      waitlistOffers.set(offer.id, copy({ ...offer, status: 'declined' }));
      const entry = waitlistEntries.get(offer.entryId);
      if (entry) waitlistEntries.set(entry.id, copy({ ...entry, status: 'declined' }));
      offerNextForTier(offer.tierId, new Date(nowTime));
      return copy(waitlistOffers.get(offer.id));
    },
    async acceptWaitlistOffer(offerId, userId, now) {
      const offer = waitlistOffers.get(offerId);
      if (!offer) return undefined;
      if (offer.userId !== userId) {
        throw new DomainError('FORBIDDEN', 'You cannot accept another attendee offer');
      }
      const nowDate = new Date(now instanceof Date ? now : new Date(now));
      if (offer.status !== 'active') {
        if (offer.status === 'expired') {
          throw new DomainError('OFFER_EXPIRED', 'The offer has expired');
        }
        throw new DomainError('INVALID_TRANSITION', 'The offer is no longer valid');
      }
      if (nowDate.getTime() >= Date.parse(offer.expiresAt)) {
        await this.expireWaitlistOffersAndAdvance(nowDate);
        throw new DomainError('OFFER_EXPIRED', 'The offer has expired');
      }
      const tier = tiers.get(offer.tierId);
      if (
        !tier
        || tier.offeredQuantity < offer.quantity
        || tier.sold + offer.quantity > tier.capacity
      ) {
        throw new DomainError('INVALID_TRANSITION', 'The offer is no longer valid');
      }
      const event = events.get(tier.eventId);
      if (!event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'The event is no longer accepting bookings');
      }
      tier.offeredQuantity -= offer.quantity;
      tier.sold += offer.quantity;
      const bookingReference = uniqueReference();
      const booking = {
        id: newId(),
        reference: bookingReference,
        userId,
        eventId: tier.eventId,
        tierId: offer.tierId,
        quantity: offer.quantity,
        amountCents: tier.priceCents * offer.quantity,
        status: 'pending',
        createdAt: nowDate.toISOString(),
      };
      bookings.set(booking.reference, copy(booking));
      waitlistOffers.set(offer.id, copy({ ...offer, status: 'accepted', bookingReference }));
      const entry = waitlistEntries.get(offer.entryId);
      if (entry) waitlistEntries.set(entry.id, copy({ ...entry, status: 'accepted' }));
      return copy(booking);
    },
    async expirePendingBookingAndReleaseSeats(reference, cutoffIso, expiredAt) {
      const existing = bookings.get(reference);
      const cutoff = Date.parse(cutoffIso);
      if (
        !existing
        || existing.status !== 'pending'
        || existing.paymentInProgress
        || !Number.isFinite(Date.parse(existing.createdAt))
        || cutoff < Date.parse(existing.createdAt) + 15 * 60 * 1000
      ) {
        return undefined;
      }
      const tier = tiers.get(existing.tierId);
      if (!tier || tier.sold < existing.quantity) {
        throw new Error('Booking inventory could not be released');
      }
      tier.sold -= existing.quantity;
      offerNextForTier(existing.tierId, expiredAt);
      const expired = copy({
        ...existing,
        status: 'cancelled',
        cancelledAt: expiredAt,
        expiredAt,
      });
      bookings.set(reference, expired);
      return copy(expired);
    },
    async expirePendingBookingsAndReleaseSeats(now) {
      const cutoff = new Date(now instanceof Date ? now : new Date(now)).getTime();
      const eligible = [];
      for (const existing of bookings.values()) {
        if (
          existing.status === 'pending'
          && !existing.paymentInProgress
          && Number.isFinite(Date.parse(existing.createdAt))
          && cutoff >= Date.parse(existing.createdAt) + 15 * 60 * 1000
        ) {
          eligible.push(existing);
        }
      }
      for (const existing of eligible) {
        const tier = tiers.get(existing.tierId);
        if (!tier || tier.sold < existing.quantity) {
          throw new Error('Booking inventory could not be released');
        }
      }
      const expiredAt = new Date(cutoff).toISOString();
      for (const existing of eligible) {
        const tier = tiers.get(existing.tierId);
        tier.sold -= existing.quantity;
        bookings.set(existing.reference, copy({
          ...existing,
          status: 'cancelled',
          cancelledAt: expiredAt,
          expiredAt,
        }));
        offerNextForTier(existing.tierId, new Date(cutoff));
      }
      return eligible.map((existing) => copy(bookings.get(existing.reference)));
    },
    async beginPayment(reference, expectedStatus, paymentAttemptId) {
      const existing = bookings.get(reference);
      if (!existing || existing.status !== expectedStatus) return undefined;
      if (existing.paymentInProgress) return copy(existing);

      const processing = copy({
        ...existing,
        paymentInProgress: true,
        paymentAttemptId,
      });
      bookings.set(reference, processing);
      return copy(processing);
    },
    async completePayment(reference, expectedStatus, paymentAttemptId, chargeId, paidAt) {
      const existing = bookings.get(reference);
      if (
        existing?.status === 'paid'
        && existing.chargeId === chargeId
      ) {
        return copy(existing);
      }
      if (
        !existing
        || existing.status !== expectedStatus
        || !existing.paymentInProgress
        || existing.paymentAttemptId !== paymentAttemptId
      ) {
        return undefined;
      }

      const paid = copy({
        ...existing,
        status: 'paid',
        chargeId,
        paidAt,
        paymentInProgress: false,
        paymentAttemptId: undefined,
      });
      bookings.set(reference, paid);
      return copy(paid);
    },
    async failPayment(reference, expectedStatus, paymentAttemptId) {
      const existing = bookings.get(reference);
      if (
        !existing
        || existing.status !== expectedStatus
        || !existing.paymentInProgress
        || existing.paymentAttemptId !== paymentAttemptId
      ) {
        return copy(existing);
      }

      const pending = copy({
        ...existing,
        paymentInProgress: false,
        paymentAttemptId: undefined,
      });
      bookings.set(reference, pending);
      return copy(pending);
    },
    async prepareRefundAmount(reference, expectedStatus, refundAmountCents) {
      const existing = bookings.get(reference);
      if (!existing || existing.status !== expectedStatus) return undefined;
      if (existing.refundAmountCents !== undefined && existing.refundAmountCents !== null) {
        return copy(existing);
      }

      const prepared = copy({ ...existing, refundAmountCents });
      bookings.set(reference, prepared);
      return copy(prepared);
    },
    async recordRefundSuccess(reference, expectedStatus, refundAmountCents, refundId, succeededAt) {
      const existing = bookings.get(reference);
      if (
        !existing
        || existing.status !== expectedStatus
        || existing.refundAmountCents !== refundAmountCents
      ) {
        return undefined;
      }

      if (existing.refundGatewayRefundId != null || existing.refundGatewaySucceededAt != null) {
        if (
          existing.refundGatewayRefundId !== refundId
          || existing.refundGatewaySucceededAt == null
        ) {
          return undefined;
        }
        return copy(existing);
      }

      const saved = copy({
        ...existing,
        refundGatewayRefundId: refundId,
        refundGatewaySucceededAt: succeededAt,
      });
      bookings.set(reference, saved);
      return copy(saved);
    },
    async cancelBookingAndReleaseSeats(booking, expectedStatus) {
      const existing = bookings.get(booking.reference);
      if (!existing || existing.status !== expectedStatus) return undefined;
      if (existing.status === 'pending' && existing.paymentInProgress) return undefined;
      if (
        existing.status === 'paid'
        && (
          existing.refundAmountCents !== booking.refundAmountCents
          || (
            booking.refundAmountCents > 0
            && (
              existing.refundGatewayRefundId == null
              || existing.refundGatewaySucceededAt == null
            )
          )
        )
      ) {
        return undefined;
      }

      const tier = tiers.get(existing.tierId);
      if (!tier || tier.sold < existing.quantity) {
        throw new Error('Booking inventory could not be released');
      }

      const saved = copy({ ...existing, ...booking });
      tier.sold -= existing.quantity;
      offerNextForTier(existing.tierId, booking.cancelledAt);
      bookings.set(saved.reference, saved);
      return copy(saved);
    },

    close() {},
  };
}

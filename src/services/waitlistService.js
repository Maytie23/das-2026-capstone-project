import { DomainError } from '../domain/errors.js';
import { createClock } from '../lib/clock.js';
import { requireText } from '../domain/validation.js';
import { requireActor } from './eventService.js';

export function createWaitlistService({ repository, now }) {
  const clock = createClock({ now });

  function publicBooking(booking) {
    if (!booking) return booking;
    const {
      id,
      userId,
      paymentInProgress,
      paymentAttemptId,
      refundGatewayRefundId,
      refundGatewaySucceededAt,
      ...visible
    } = booking;
    return visible;
  }

  return {
    async join(actorId, tierId, input) {
      const userId = requireActor(actorId);
      requireText(tierId, 'tierId');
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      return repository.joinWaitlist(tierId, userId, input.quantity, clock.now().toISOString());
    },
    async leave(actorId, entryId) {
      const userId = requireActor(actorId);
      requireText(entryId, 'entryId');
      const left = await repository.leaveWaitlist(entryId, userId);
      if (!left) throw new DomainError('NOT_FOUND', 'Waitlist entry not found');
      return left;
    },
    async listMine(actorId) {
      const userId = requireActor(actorId);
      return repository.listWaitlistForUser(userId);
    },
    async accept(actorId, offerId) {
      const userId = requireActor(actorId);
      requireText(offerId, 'offerId');
      const booking = await repository.acceptWaitlistOffer(offerId, userId, clock.now());
      if (!booking) throw new DomainError('NOT_FOUND', 'Waitlist offer not found');
      return publicBooking(booking);
    },
    async decline(actorId, offerId) {
      const userId = requireActor(actorId);
      requireText(offerId, 'offerId');
      const offer = await repository.declineWaitlistOffer(offerId, userId, clock.now());
      if (!offer) throw new DomainError('NOT_FOUND', 'Waitlist offer not found');
      return offer;
    },
  };
}

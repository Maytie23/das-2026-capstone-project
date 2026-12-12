import { DomainError } from '../domain/errors.js';
import { createClock } from '../lib/clock.js';

function invalidTicket() {
  return new DomainError('INVALID', 'Ticket code is invalid');
}

export function createCheckInService({ repository, ticketTokenSigner, now }) {
  if (!ticketTokenSigner || typeof ticketTokenSigner.verify !== 'function') {
    throw new TypeError('Ticket token signer is required for check-in');
  }
  const clock = createClock({ now });

  return {
    async checkIn(eventId, token) {
      if (typeof eventId !== 'string' || eventId.trim() === '') {
        throw new DomainError('VALIDATION', 'eventId is required');
      }

      const claims = ticketTokenSigner.verify(token);
      if (!claims) throw invalidTicket();

      const result = await repository.checkInBooking(
        claims.reference,
        eventId,
        clock.now().toISOString(),
      );
      const booking = result?.booking;

      if (result?.checkedIn) {
        return {
          reference: booking.reference,
          eventId: booking.eventId,
          status: booking.status,
          checkedInAt: booking.checkedInAt,
        };
      }

      if (!booking || booking.eventId !== eventId) throw invalidTicket();
      if (booking.status === 'checked_in') {
        if (typeof booking.checkedInAt !== 'string' || booking.checkedInAt === '') {
          throw new Error('Checked-in booking is missing its check-in timestamp');
        }
        throw new DomainError('ALREADY_CHECKED_IN', 'This ticket has already been checked in', {
          checkedInAt: booking.checkedInAt,
        });
      }
      throw new DomainError('INVALID_STATE', 'This booking is not eligible for check-in');
    },
  };
}

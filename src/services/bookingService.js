import { assertTransition } from '../domain/bookingStateMachine.js';
import { isPendingBookingExpired } from '../domain/bookingHold.js';
import { DomainError } from '../domain/errors.js';
import { assertEventNotStarted, calculateRefund } from '../domain/refundPolicy.js';
import { newId, referenceCode } from '../domain/ids.js';
import { createClock } from '../lib/clock.js';
import { requireQuantity, requireText, soldOutError } from '../domain/validation.js';
import { requireActor } from './eventService.js';

function toPublicBooking(booking) {
  const {
    id,
    userId,
    chargeId,
    paymentInProgress,
    paymentAttemptId,
    expiredAt,
    refundGatewayRefundId,
    refundGatewaySucceededAt,
    ...visible
  } = booking;
  return visible;
}

function isSuccessfulRefund(refund, amountCents) {
  return refund?.status === 'succeeded'
    && refund.amountCents === amountCents
    && typeof refund.refundId === 'string'
    && refund.refundId.length > 0;
}

function assertExpectedRefundAmount(expectedAmountCents, actualAmountCents) {
  if (expectedAmountCents !== undefined && expectedAmountCents !== actualAmountCents) {
    throw new DomainError(
      'REFUND_AMOUNT_CHANGED',
      'The refund amount has changed. Review the updated amount and confirm cancellation again.',
      { refundAmountCents: actualAmountCents },
    );
  }
}

export function createBookingService({ repository, paymentGateway, now, ticketTokenSigner }) {
  const clock = createClock({ now });

  async function getOwnBooking(actorId, reference) {
    const booking = await repository.findBookingByReference(String(reference).toUpperCase());
    if (!booking) throw new DomainError('NOT_FOUND', 'Booking not found');
    if (booking.userId !== actorId) {
      throw new DomainError('FORBIDDEN', 'Only the person who made this booking can do that');
    }
    return booking;
  }

  async function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (await repository.findBookingByReference(reference));
    return reference;
  }

  return {
    async book(actorId, input) {
      const userId = requireActor(actorId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      const { tierId, quantity } = input;
      requireText(tierId, 'tierId');
      requireQuantity(quantity);

      const tier = await repository.findTier(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.findEvent(tier.eventId);
      if (!event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'This event is not open for booking');
      }

      const booking = {
        id: newId(),
        reference: await uniqueReference(),
        userId,
        eventId: event.id,
        tierId,
        quantity,
        amountCents: tier.priceCents * quantity,
        status: 'pending',
        createdAt: clock.now().toISOString(),
      };
      const saved = await repository.reserveSeatsAndInsertBooking(booking);
      if (!saved) throw soldOutError((await repository.findTier(tierId)) ?? tier);
      return toPublicBooking(saved);
    },

    // The caller's own bookings, newest first, each with enough about the event
    // and tier to show a ticket without another request.
    async listMine(actorId) {
      const bookings = await repository.listBookingsForUser(requireActor(actorId));
      return Promise.all(
        bookings.map(async (booking) => {
          const [event, tier] = await Promise.all([
            repository.findEvent(booking.eventId),
            repository.findTier(booking.tierId),
          ]);
          return {
            ...toPublicBooking(booking),
            event: event && { title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt },
            tierName: tier?.name,
          };
        }),
      );
    },

    async getBooking(actorId, reference) {
      return toPublicBooking(await getOwnBooking(requireActor(actorId), reference));
    },

    async getTicketToken(actorId, reference) {
      const booking = await getOwnBooking(requireActor(actorId), reference);
      if (booking.status !== 'paid') {
        throw new DomainError('INVALID_STATE', 'A signed ticket is available only for a paid booking');
      }
      if (!ticketTokenSigner) throw new Error('Ticket signer is not configured');
      return { token: ticketTokenSigner.sign(booking.reference) };
    },

    async previewCancellation(actorId, reference) {
      const booking = await getOwnBooking(requireActor(actorId), reference);
      if (booking.status === 'cancelled' && booking.expiredAt) {
        throw new DomainError('BOOKING_EXPIRED', 'The unpaid booking hold has expired');
      }
      assertTransition(booking.status, 'cancelled');

      if (booking.status === 'pending') {
        if (booking.paymentInProgress) {
          throw new DomainError('INVALID_TRANSITION', 'Payment is still processing; retry this request.');
        }
        if (isPendingBookingExpired({ createdAt: booking.createdAt, now: clock.now() })) {
          throw new DomainError('BOOKING_EXPIRED', 'The unpaid booking hold has expired');
        }
        return {
          reference: booking.reference,
          status: booking.status,
          refundAmountCents: 0,
        };
      }

      const event = await repository.findEvent(booking.eventId);
      if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
      const refundAmountCents = booking.refundAmountCents
        ?? calculateRefund({
          amountCents: booking.amountCents,
          startsAt: event.startsAt,
          now: clock.now(),
        });
      return {
        reference: booking.reference,
        status: booking.status,
        refundAmountCents,
      };
    },

    async listOrganizerReservations(actorId) {
      const bookings = await repository.listBookingsForOrganizer(requireActor(actorId));
      return Promise.all(bookings.map(async (booking) => {
        const [event, tier] = await Promise.all([
          repository.findEvent(booking.eventId),
          repository.findTier(booking.tierId),
        ]);
        return {
          ...toPublicBooking(booking),
          event: event && {
            title: event.title,
            city: event.city,
            venue: event.venue,
            startsAt: event.startsAt,
          },
          tierName: tier?.name,
        };
      }));
    },

    async pay(actorId, reference, input) {
      const booking = await getOwnBooking(requireActor(actorId), reference);
      if (booking.status === 'cancelled' && booking.expiredAt) {
        throw new DomainError('BOOKING_EXPIRED', 'The unpaid booking hold has expired');
      }
      const holdNow = clock.now();
      if (
        booking.status === 'pending'
        && !booking.paymentInProgress
        && isPendingBookingExpired({ createdAt: booking.createdAt, now: holdNow })
      ) {
        const expiredAt = holdNow.toISOString();
        const expired = await repository.expirePendingBookingAndReleaseSeats(
          booking.reference,
          holdNow.toISOString(),
          expiredAt,
        );
        if (expired?.expiredAt) {
          throw new DomainError('BOOKING_EXPIRED', 'The unpaid booking hold has expired');
        }
        const current = await repository.findBookingByReference(booking.reference);
        if (current?.status === 'cancelled' && current.expiredAt) {
          throw new DomainError('BOOKING_EXPIRED', 'The unpaid booking hold has expired');
        }
        if (!current || current.status !== 'pending') {
          throw new DomainError('INVALID_TRANSITION', 'This booking has already changed state');
        }
      }
      // Paying a paid or cancelled booking is refused before any money moves.
      assertTransition(booking.status, 'paid');
      const paymentToken = requireText(input?.paymentToken, 'paymentToken');
      const processing = await repository.beginPayment(
        booking.reference,
        'pending',
        newId(),
      );
      if (!processing) {
        const current = await repository.findBookingByReference(booking.reference);
        if (current?.status === 'cancelled' && current.expiredAt) {
          throw new DomainError('BOOKING_EXPIRED', 'The unpaid booking hold has expired');
        }
        throw new DomainError('INVALID_TRANSITION', 'This booking has already changed state');
      }

      // The booking reference is the idempotency key: even if two pay requests
      // race past the check above, the gateway charges only once.
      const charge = await paymentGateway.charge({
        amountCents: processing.amountCents,
        paymentToken,
        idempotencyKey: processing.reference,
        paymentAttemptId: processing.paymentAttemptId,
      });
      if (charge.status === 'processing') {
        throw new DomainError('INVALID_TRANSITION', 'Payment is still processing; retry this request.');
      }
      if (charge.status !== 'succeeded') {
        if (charge.status === 'declined' || charge.status === 'failed') {
          const current = await repository.failPayment(
            processing.reference,
            'pending',
            processing.paymentAttemptId,
          );
          if (current?.status === 'paid') return toPublicBooking(current);
          throw new DomainError('PAYMENT_DECLINED', 'The card was declined. Try another card.');
        }
        throw new DomainError('INVALID_TRANSITION', 'Payment outcome is not confirmed; retry this request.');
      }

      const paid = await repository.completePayment(
        processing.reference,
        'pending',
        processing.paymentAttemptId,
        charge.chargeId,
        clock.now().toISOString(),
      );
      if (!paid) {
        throw new DomainError('INVALID_TRANSITION', 'This booking has already changed state');
      }
      return toPublicBooking(paid);
    },

    async expirePendingBookings(now = clock.now()) {
      return repository.expirePendingBookingsAndReleaseSeats(now);
    },

    async expireWaitlistOffers(now = clock.now()) {
      return repository.expireWaitlistOffersAndAdvance(now);
    },

    async cancel(actorId, reference, options) {
      let booking = await getOwnBooking(requireActor(actorId), reference);
      const expectedRefundAmountCents = options?.expectedRefundAmountCents;
      if (expectedRefundAmountCents !== undefined
        && (!Number.isSafeInteger(expectedRefundAmountCents) || expectedRefundAmountCents < 0)) {
        throw new DomainError('VALIDATION', 'expectedRefundAmountCents must be a non-negative integer');
      }
      if (booking.status === 'cancelled' && booking.expiredAt) {
        throw new DomainError('BOOKING_EXPIRED', 'The unpaid booking hold has expired');
      }
      assertTransition(booking.status, 'cancelled');

      const now = clock.now();
      const cancelledAt = now.toISOString();
      let status = 'cancelled';
      let refundAmountCents;
      let refundedAt;

      if (booking.status === 'pending') {
        assertExpectedRefundAmount(expectedRefundAmountCents, 0);
      }

      if (booking.status === 'paid') {
        const event = await repository.findEvent(booking.eventId);
        if (!event) throw new DomainError('NOT_FOUND', 'Event not found');

        refundAmountCents = booking.refundAmountCents;
        if (refundAmountCents === undefined || refundAmountCents === null) {
          const calculatedAmountCents = calculateRefund({
            amountCents: booking.amountCents,
            startsAt: event.startsAt,
            now,
          });
          assertExpectedRefundAmount(expectedRefundAmountCents, calculatedAmountCents);
          const prepared = await repository.prepareRefundAmount(
            booking.reference,
            'paid',
            calculatedAmountCents,
          );
          if (!prepared) {
            throw new DomainError('INVALID_TRANSITION', 'This booking has already changed state');
          }
          booking = prepared;
          refundAmountCents = prepared.refundAmountCents;
        }
        assertExpectedRefundAmount(expectedRefundAmountCents, refundAmountCents);

        const gatewayRefundSucceeded = Boolean(
          booking.refundGatewayRefundId && booking.refundGatewaySucceededAt,
        );
        if (refundAmountCents === 0) {
          assertEventNotStarted({ startsAt: event.startsAt, now: clock.now() });
        } else if (!gatewayRefundSucceeded) {
          let eventStarted = false;
          try {
            assertEventNotStarted({ startsAt: event.startsAt, now: clock.now() });
          } catch (error) {
            if (error.code !== 'EVENT_STARTED') throw error;
            eventStarted = true;
          }

          const refundRequest = {
            chargeId: booking.chargeId,
            amountCents: refundAmountCents,
            idempotencyKey: booking.reference,
          };
          let refund;
          if (eventStarted) {
            if (typeof paymentGateway.lookupRefund !== 'function') {
              throw new DomainError('EVENT_STARTED', 'The event has already started');
            }
            try {
              refund = await paymentGateway.lookupRefund(refundRequest);
            } catch {
              throw new DomainError('EVENT_STARTED', 'The event has already started');
            }
            if (!isSuccessfulRefund(refund, refundAmountCents)) {
              throw new DomainError('EVENT_STARTED', 'The event has already started');
            }
          } else {
            try {
              refund = await paymentGateway.refund(refundRequest);
            } catch {
              throw new DomainError('REFUND_FAILED', 'The refund could not be completed; try again.');
            }
            if (!isSuccessfulRefund(refund, refundAmountCents)) {
              throw new DomainError('REFUND_FAILED', 'The refund could not be completed; try again.');
            }
          }

          const recorded = await repository.recordRefundSuccess(
            booking.reference,
            'paid',
            refundAmountCents,
            refund.refundId,
            clock.now().toISOString(),
          );
          if (!recorded) {
            throw new DomainError('INVALID_TRANSITION', 'This booking has already changed state');
          }
          booking = recorded;
        }

        status = refundAmountCents > 0 ? 'refunded' : 'cancelled';
        assertTransition(booking.status, status);
        refundedAt = cancelledAt;
      }

      const cancelled = {
        ...booking,
        status,
        cancelledAt,
        ...(booking.status === 'paid' ? { refundAmountCents, refundedAt } : {}),
      };
      const saved = await repository.cancelBookingAndReleaseSeats(cancelled, booking.status);
      if (!saved) {
        throw new DomainError('INVALID_TRANSITION', 'This booking has already changed state');
      }
      return toPublicBooking(saved);
    },
  };
}

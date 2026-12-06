import { clear, el, formatDate, formatMoney } from './ui.js';

export function validateTicketQuantity(tier, quantity) {
  if (!tier || typeof tier.id !== 'string' || !Number.isInteger(tier.seatsLeft) || tier.seatsLeft < 1) {
    return 'This ticket tier is not available.';
  }
  const maximum = Math.min(10, tier.seatsLeft);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maximum) {
    return `Choose between 1 and ${maximum} tickets.`;
  }
  return null;
}

export function bookingAccessMessage(user, verificationFailed) {
  if (verificationFailed) {
    return 'Could not verify your session. Ticket booking is unavailable until your connection is restored.';
  }
  if (user && user.role !== 'attendee') {
    return 'Ticket booking is available only to attendee accounts.';
  }
  return null;
}

export function createSubmissionGuard() {
  let inProgress = false;
  return async function runSubmission(action) {
    if (inProgress) return false;
    inProgress = true;
    try {
      await action();
      return true;
    } finally {
      inProgress = false;
    }
  };
}

export function bookingErrorMessage(error, context = 'booking') {
  switch (error?.code) {
    case 'SOLD_OUT':
      return 'That ticket tier is sold out or no longer has enough seats. The event information has been refreshed.';
    case 'INVALID_STATE':
      return 'This event is no longer accepting bookings.';
    case 'UNAUTHENTICATED':
      return 'Your session has expired. Log in again to continue.';
    case 'FORBIDDEN':
      return context === 'payment'
        ? 'Only the attendee who owns this booking can pay for it.'
        : 'Booking tickets is available only to attendee accounts.';
    case 'PAYMENT_DECLINED':
      return 'Payment was declined. You can try the other test payment method.';
    case 'HOLD_EXPIRED':
      return 'The server could not complete payment for this booking. Check My Tickets before trying again.';
    case 'INVALID_TRANSITION':
      return 'This booking has already been paid or can no longer be paid.';
    case 'NETWORK_ERROR':
      return 'Could not connect to the server. Check your connection and try again.';
    case 'VALIDATION':
      return context === 'payment'
        ? 'The payment request was not valid. Please try again.'
        : 'Check the ticket selection and try again.';
    default:
      return context === 'payment'
        ? 'We could not confirm the payment. Check My Tickets before trying again.'
        : 'We could not create the booking. Please try again.';
  }
}

export function bookingStatusLabel(status) {
  switch (status) {
    case 'paid': return 'Paid';
    case 'pending': return 'Payment pending';
    case 'cancelled': return 'Cancelled';
    case 'refunded': return 'Refunded';
    case 'checked_in': return 'Checked in';
    default: return 'Status unavailable';
  }
}

function eventDate(startsAt) {
  return typeof startsAt === 'string' && Number.isFinite(Date.parse(startsAt))
    ? formatDate(startsAt)
    : 'Date unavailable';
}

export function bookingCard(booking) {
  const event = booking.event ?? {};
  const venueParts = [event.city, event.venue].filter((part) => typeof part === 'string' && part !== '');
  const total = Number.isSafeInteger(booking.amountCents)
    ? formatMoney(booking.amountCents)
    : 'Total unavailable';

  return el('li', { class: 'ticket-card' }, [
    el('h2', { text: event.title || 'Event details unavailable' }),
    el('p', { class: 'meta', text: `Booking reference: ${booking.reference}` }),
    el('p', { class: 'meta', text: eventDate(event.startsAt) }),
    venueParts.length > 0
      ? el('p', { class: 'meta', text: venueParts.join(' · ') })
      : el('p', { class: 'meta', text: 'Venue unavailable' }),
    el('p', { text: `Ticket tier: ${booking.tierName || 'Tier details unavailable'}` }),
    el('p', { text: `Quantity: ${booking.quantity}` }),
    el('p', { class: 'price', text: `Total: ${total}` }),
    el('p', { class: 'booking-status', text: `Status: ${bookingStatusLabel(booking.status)}` }),
  ]);
}

export function renderBookingList(list, bookings) {
  clear(list);
  list.append(...bookings.map(bookingCard));
  return bookings.length;
}

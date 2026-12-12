import * as api from '../api.js';
import { authPageUrl } from '../authForm.js';
import { createTicketQrSection, renderBookingList } from '../bookingUi.js';
import { session } from '../session.js';
import { isTicketToken } from '../ticketQr.js';
import { clear, el, formatMoney } from '../ui.js';

function cancellationErrorMessage(error) {
  switch (error?.code) {
    case 'EVENT_STARTED':
      return 'The event has started. A new refund cannot be initiated.';
    case 'REFUND_FAILED':
      return 'The refund failed and your booking is unchanged. You can retry cancellation before the event starts.';
    case 'BOOKING_EXPIRED':
      return 'This unpaid booking has expired and cannot be cancelled.';
    case 'FORBIDDEN':
      return 'Only the attendee who owns this booking can cancel it.';
    case 'INVALID_TRANSITION':
      return 'This booking has already changed and can no longer be cancelled.';
    case 'NETWORK_ERROR':
      return 'Could not connect to the server. Check your connection and try again.';
    default:
      return 'Could not complete the cancellation. Please try again.';
  }
}

function cancellationActions(booking, updateBooking) {
  const actions = el('div', { class: 'cancellation-actions' });
  const reviewButton = el('button', {
    type: 'button',
    class: 'secondary',
    text: 'Review cancellation',
  });
  const message = el('p', { class: 'status', role: 'status', text: '' });
  actions.append(reviewButton, message);

  let busy = false;
  let completed = false;
  let preview;
  let refundLine;
  let confirmButton;
  let keepButton;

  function redirectForAuthentication(error) {
    if (error?.status === 401 || error?.code === 'UNAUTHENTICATED') {
      location.assign(authPageUrl('/login', '/tickets'));
      return true;
    }
    return false;
  }

  reviewButton.addEventListener('click', async () => {
    if (busy || completed) return;
    busy = true;
    reviewButton.disabled = true;
    message.textContent = 'Loading refund preview…';
    try {
      preview = await api.previewCancellation(booking.reference);
      if (!Number.isSafeInteger(preview?.refundAmountCents) || preview.refundAmountCents < 0) {
        throw new Error('The server returned an invalid cancellation preview.');
      }
      refundLine = el('p', {
        class: 'refund-amount',
        text: `Refund preview: ${formatMoney(preview.refundAmountCents)}`,
      });
      confirmButton = el('button', {
        type: 'button',
        class: 'primary',
        text: 'Confirm cancellation',
      });
      keepButton = el('button', {
        type: 'button',
        class: 'secondary',
        text: 'Keep booking',
      });
      actions.append(refundLine, confirmButton, keepButton);
      message.textContent = "A first cancellation uses the server's current time and policy. A retry reuses any amount already prepared. If the amount changes before confirmation, review and confirm the updated amount.";
      reviewButton.hidden = true;

      confirmButton.addEventListener('click', async () => {
        if (busy || completed || !preview) return;
        busy = true;
        confirmButton.disabled = true;
        keepButton.disabled = true;
        try {
          const result = await api.cancelBooking(booking.reference, preview.refundAmountCents);
          completed = true;
          updateBooking(result);
          const refundAmountCents = Number.isSafeInteger(result.refundAmountCents)
            ? result.refundAmountCents
            : 0;
          message.textContent = `${result.status === 'refunded' ? 'Refunded' : 'Cancelled'}: ${formatMoney(refundAmountCents)}.`;
          confirmButton.hidden = true;
          keepButton.hidden = true;
        } catch (error) {
          if (redirectForAuthentication(error)) return;
          if (error?.code === 'REFUND_AMOUNT_CHANGED') {
            const updatedAmount = error.details?.refundAmountCents;
            if (Number.isSafeInteger(updatedAmount) && updatedAmount >= 0) {
              preview = { ...preview, refundAmountCents: updatedAmount };
              refundLine.textContent = `Updated refund preview: ${formatMoney(updatedAmount)}`;
              message.textContent = 'The cancellation was not submitted because the amount changed. Review the updated amount and confirm again.';
              confirmButton.textContent = 'Confirm cancellation';
              confirmButton.disabled = false;
              keepButton.disabled = false;
            } else {
              message.textContent = 'The refund amount changed, but the updated amount could not be loaded. Review the cancellation again before confirming.';
              confirmButton.disabled = true;
              keepButton.disabled = false;
            }
          } else {
            message.textContent = cancellationErrorMessage(error);
            if (error?.code === 'REFUND_FAILED') {
              confirmButton.textContent = 'Retry cancellation';
              confirmButton.disabled = false;
              keepButton.disabled = false;
            } else if (error?.code === 'EVENT_STARTED' || error?.code === 'BOOKING_EXPIRED') {
              confirmButton.disabled = true;
              keepButton.disabled = false;
            } else {
              confirmButton.disabled = false;
              keepButton.disabled = false;
            }
          }
        } finally {
          busy = false;
        }
      });
      keepButton.addEventListener('click', () => {
        if (busy || completed) return;
        preview = undefined;
        refundLine.remove();
        confirmButton.remove();
        keepButton.remove();
        reviewButton.hidden = false;
        reviewButton.disabled = false;
        message.textContent = '';
      });
    } catch (error) {
      if (redirectForAuthentication(error)) return;
      message.textContent = cancellationErrorMessage(error);
      reviewButton.disabled = error?.code === 'EVENT_STARTED' || error?.code === 'BOOKING_EXPIRED';
    } finally {
      busy = false;
      if (!completed && !reviewButton.hidden && !reviewButton.disabled) reviewButton.disabled = false;
    }
  });

  return actions;
}

const status = document.querySelector('#ticket-status');
const list = document.querySelector('#ticket-list');

function showMessage(message, link) {
  clear(list);
  status.textContent = message;
  if (link) {
    list.append(el('li', {}, [el('a', { href: link.href, text: link.text })]));
  }
}

async function loadTicketQrCodes(bookings, list) {
  const cards = Array.from(list.children).slice(0, bookings.length);
  await Promise.all(bookings.map(async (booking, index) => {
    if (booking.status !== 'paid') return;
    const section = Array.from(cards[index].children)
      .find((child) => child.className === 'ticket-qr');
    if (!section) return;

    try {
      const result = await api.getTicketToken(booking.reference);
      if (!isTicketToken(result?.token)) throw new Error('Invalid ticket token response');
      booking.ticketToken = result.token;
      booking.ticketTokenState = 'ready';
      section.replaceChildren(...Array.from(createTicketQrSection('ready', result.token).children));
    } catch (error) {
      if (error?.status === 401 || error?.code === 'UNAUTHENTICATED') {
        location.assign(authPageUrl('/login', '/tickets'));
        return;
      }
      booking.ticketTokenState = 'failed';
      section.replaceChildren(...Array.from(createTicketQrSection('failed').children));
    }
  }));
}

async function loadTickets() {
  status.textContent = 'Checking your attendee session…';
  try {
    const user = await session.getCurrentUser();
    if (!user) {
      location.assign(authPageUrl('/login', '/tickets'));
      return;
    }
    if (user.role !== 'attendee') {
      showMessage('My Tickets is available only to attendee accounts.', {
        href: user.role === 'organizer' ? '/organizer' : '/',
        text: user.role === 'organizer' ? 'Go to Organizer Dashboard' : 'Back to events',
      });
      return;
    }

    status.textContent = 'Loading your tickets…';
    const result = await api.listBookings();
    if (!Array.isArray(result.bookings)) {
      showMessage('The server returned an unexpected ticket list. Please try again later.');
      return;
    }
    let waitlist = { entries: [], offers: [] };
    try {
      waitlist = await api.listWaitlist();
    } catch {
      // Booking list remains available even if waitlist status cannot be loaded.
    }
    const activeOffers = waitlist.offers?.filter((offer) => offer.status === 'active') ?? [];
    if (activeOffers.length > 0) {
      status.textContent = `${activeOffers.length} active waitlist offer(s)`;
    }
    if (result.bookings.length === 0) {
      clear(list);
      if (activeOffers.length === 0) status.textContent = 'You do not have any bookings yet.';
      list.append(el('li', {}, [el('a', { href: '/', text: 'Browse events' })]));
      for (const offer of activeOffers) {
        list.append(el('li', { class: 'ticket-card' }, [
          el('h2', { text: 'Active waitlist offer' }),
          el('p', { text: `Quantity: ${offer.quantity}` }),
          el('p', { class: 'meta', text: `Expires: ${offer.expiresAt}` }),
          el('p', {}, [el('a', { href: '/', text: 'View events to accept or decline' })]),
        ]));
      }
      return;
    }
    const bookings = result.bookings.map((booking) => booking.status === 'paid'
      ? { ...booking, ticketTokenState: 'loading' }
      : booking);
    const count = renderBookingList(list, bookings, cancellationActions);
    await loadTicketQrCodes(bookings, list);
    for (const offer of activeOffers) {
      list.append(el('li', { class: 'ticket-card' }, [
        el('h2', { text: 'Active waitlist offer' }),
        el('p', { text: `Quantity: ${offer.quantity}` }),
        el('p', { class: 'meta', text: `Expires: ${offer.expiresAt}` }),
        el('p', {}, [el('a', { href: '/', text: 'View events to accept or decline' })]),
      ]));
    }
    status.textContent = `${count} booking(s)`;
  } catch (error) {
    if (error?.status === 401 || error?.code === 'UNAUTHENTICATED') {
      location.assign(authPageUrl('/login', '/tickets'));
      return;
    }
    if (error?.code === 'FORBIDDEN') {
      showMessage('Only attendee accounts can access My Tickets.');
      return;
    }
    showMessage(
      error?.code === 'NETWORK_ERROR'
        ? 'Could not connect to the server. Check your connection and try again.'
        : error?.code === 'INVALID_RESPONSE'
          ? 'The server returned an invalid ticket list. Please try again later.'
        : 'We could not load your tickets. Please try again.',
      { href: '/', text: 'Back to events' },
    );
  }
}

export const pageReady = loadTickets();

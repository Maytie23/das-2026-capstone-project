import * as api from '../api.js';
import { authPageUrl } from '../authForm.js';
import {
  bookingErrorMessage,
  bookingAccessMessage,
  createSubmissionGuard,
  validateTicketQuantity,
} from '../bookingUi.js';
import { session } from '../session.js';
import { el, clear, formatMoney, formatDate, formatCountdown, remainingSeconds } from '../ui.js';
import { createOfferCountdown } from '../offerCountdown.js';

const page = document.querySelector('#page');
const eventId = new URLSearchParams(location.search).get('id');
let countdownTimer = null;
let expiredOfferRefreshInProgress = false;
const refreshedExpiredOfferIds = new Set();

function clearCountdownTimer() {
  if (countdownTimer !== null) {
    if (typeof countdownTimer.stop === 'function') countdownTimer.stop();
    else clearInterval(countdownTimer);
  }
  countdownTimer = null;
}

window.addEventListener('pagehide', (event) => {
  if (!event.persisted) clearCountdownTimer();
}, { once: true });

function showError(message) {
  clear(page);
  page.append(
    el('p', { role: 'alert', class: 'error', text: message }),
    el('p', {}, [el('a', { href: '/', text: 'Back to all events' })]),
  );
}

function currentEventPath(id) {
  return `/event?id=${encodeURIComponent(id)}`;
}

function refreshExpiredOffer(offerId) {
  if (refreshedExpiredOfferIds.has(offerId)) return;
  refreshedExpiredOfferIds.add(offerId);
  if (expiredOfferRefreshInProgress) return;

  expiredOfferRefreshInProgress = true;
  void showEvent('The timed offer expired. The latest waitlist state is being shown.')
    .finally(() => {
      expiredOfferRefreshInProgress = false;
    });
}

async function showEvent(notice) {
  clearCountdownTimer();
  clear(page);
  page.append(el('p', { role: 'status', class: 'status', text: 'Loading…' }));
  let event;
  try {
    event = await api.getEvent(eventId);
  } catch (error) {
    showError(error.code === 'NOT_FOUND' ? 'We could not find that event.' : 'Could not load the event. Please try again.');
    return;
  }
  let user = null;
  let sessionVerificationFailed = false;
  try {
    user = await session.getCurrentUser();
  } catch {
    sessionVerificationFailed = true;
  }
  let waitlist = { entries: [], offers: [] };
  if (user?.role === 'attendee') {
    try {
      waitlist = await api.listWaitlist();
    } catch {
      waitlist = { entries: [], offers: [] };
    }
  }
  document.title = `${event.title} | Event Ticketing`;
  clear(page);
  page.append(
    el('h1', { text: event.title }),
    el('p', { class: 'meta', text: `${event.city} · ${event.venue}` }),
    el('p', { class: 'meta', text: formatDate(event.startsAt) }),
    el('p', { role: 'alert', class: 'error', id: 'notice', text: notice ?? '' }),
    el('h2', { text: 'Tickets' }),
    el('ul', { class: 'tier-list' }, event.tiers.map((tier) => tierRow(event, tier, user, sessionVerificationFailed, waitlist))),
    el('section', { id: 'checkout', 'aria-live': 'polite' }),
  );
}

function tierRow(event, tier, user, sessionVerificationFailed, waitlist) {
  const soldOut = tier.seatsLeft === 0;
  const max = Math.min(10, tier.seatsLeft);
  const accessMessage = bookingAccessMessage(user, sessionVerificationFailed);
  const tierInfo = el('div', { class: 'tier-info' }, [
    el('h3', { text: tier.name }),
    el('p', { class: 'price', text: formatMoney(tier.priceCents) }),
    soldOut
      ? el('p', { class: 'badge badge-soldout', text: 'Sold out' })
      : el('p', { class: 'meta', text: `${tier.seatsLeft} seats left` }),
  ]);
  if (accessMessage) {
    return el('li', { class: 'tier' }, [
      tierInfo,
      el('p', { class: 'status', role: 'status', text: accessMessage }),
    ]);
  }

  if (soldOut) {
    const activeOffer = waitlist.offers.find((offer) =>
      offer.tierId === tier.id && offer.status === 'active');
    if (activeOffer) {
      const countdown = el('p', { class: 'countdown', role: 'status', text: '' });
      const message = el('p', { role: 'alert', class: 'error', text: '' });
      const acceptButton = el('button', { type: 'button', class: 'primary', text: 'Accept Offer' });
      const declineButton = el('button', { type: 'button', class: 'secondary', text: 'Decline Offer' });
      const expiresAt = Date.parse(activeOffer.expiresAt);
      const expireOffer = () => {
        countdown.textContent = 'Offer has expired';
        acceptButton.disabled = true;
        declineButton.disabled = true;
        acceptButton.hidden = true;
        declineButton.hidden = true;
        refreshExpiredOffer(activeOffer.id);
      };
      const tick = () => {
        const seconds = remainingSeconds(expiresAt);
        if (seconds === 0) {
          expireOffer();
          return 'expired';
        }
        countdown.textContent = `Offer expires in ${formatCountdown(seconds)}`;
        return 'active';
      };
      const countdownState = tick();
      if (Number.isFinite(expiresAt) && countdownState === 'active') {
        countdownTimer = createOfferCountdown({
          expiresAt: activeOffer.expiresAt,
          onTick: (seconds) => {
            countdown.textContent = `Offer expires in ${formatCountdown(seconds)}`;
          },
          onExpire: expireOffer,
        });
      }
      acceptButton.addEventListener('click', async () => {
        if (!Number.isFinite(expiresAt) || remainingSeconds(expiresAt) === 0) {
          expireOffer();
          return;
        }
        acceptButton.disabled = true;
        declineButton.disabled = true;
        message.textContent = '';
        try {
          const booking = await api.acceptWaitlistOffer(activeOffer.id);
          showCheckout(event, tier, booking);
        } catch (error) {
          if (error?.code === 'OFFER_EXPIRED') await showEvent('The offer expired. The seat may have been offered to the next attendee.');
          else message.textContent = error?.message || 'Could not accept the offer.';
        } finally {
          acceptButton.disabled = false;
          declineButton.disabled = false;
        }
      });
      declineButton.addEventListener('click', async () => {
        if (!Number.isFinite(expiresAt) || remainingSeconds(expiresAt) === 0) {
          expireOffer();
          return;
        }
        acceptButton.disabled = true;
        declineButton.disabled = true;
        try {
          await api.declineWaitlistOffer(activeOffer.id);
          await showEvent('Offer declined. The seat may have been offered to the next attendee.');
        } catch (error) {
          if (error?.code === 'OFFER_EXPIRED') await showEvent('The offer expired.');
          else message.textContent = error?.message || 'Could not decline the offer.';
        }
      });
      return el('li', { class: 'tier' }, [
        tierInfo,
        el('p', { class: 'status', role: 'status', text: `Offer for ${activeOffer.quantity} ticket(s)` }),
        countdown,
        acceptButton,
        declineButton,
        message,
      ]);
    }

    const waitingEntry = waitlist.entries.find((entry) =>
      entry.tierId === tier.id && entry.status === 'waiting');
    if (waitingEntry) {
      const leaveButton = el('button', { type: 'button', class: 'secondary', text: 'Leave Waitlist' });
      leaveButton.addEventListener('click', async () => {
        leaveButton.disabled = true;
        try {
          await api.leaveWaitlist(waitingEntry.id);
          await showEvent('You left the waitlist.');
        } catch (error) {
          await showEvent(error?.message || 'Could not leave the waitlist.');
        }
      });
      return el('li', { class: 'tier' }, [
        tierInfo,
        el('p', { class: 'status', role: 'status', text: `On waitlist: ${waitingEntry.quantity} ticket(s), position ${waitingEntry.position}` }),
        leaveButton,
      ]);
    }

    const quantityInput = el('input', {
      id: `waitlist-${tier.id}`,
      name: 'quantity',
      type: 'number',
      min: 1,
      max: 10,
      value: 1,
    });
    const joinButton = el('button', { type: 'submit', class: 'primary', text: 'Join Waitlist' });
    const message = el('p', { role: 'alert', class: 'error', text: '' });
    const form = el('form', { class: 'tier-form' }, [
      el('label', { for: `waitlist-${tier.id}`, text: 'Quantity' }),
      quantityInput,
      joinButton,
    ]);
    form.addEventListener('submit', async (submitEvent) => {
      submitEvent.preventDefault();
      joinButton.disabled = true;
      message.textContent = '';
      try {
        await api.joinWaitlist(tier.id, Number(quantityInput.value));
        await showEvent('Joined the waitlist.');
      } catch (error) {
        message.textContent = error?.code === 'ALREADY_ON_WAITLIST'
          ? 'You are already on this waitlist.'
          : error?.code === 'NOT_SOLD_OUT'
            ? 'Seats are available now. Refresh and book instead.'
            : error?.message || 'Could not join the waitlist.';
        joinButton.disabled = false;
      }
    });
    return el('li', { class: 'tier' }, [
      tierInfo,
      form,
      message,
    ]);
  }

  const inputId = `qty-${tier.id}`;
  const message = el('p', { role: 'alert', class: 'error', text: '' });
  const input = el('input', {
    id: inputId,
    name: 'quantity',
    type: 'number',
    min: 1,
    max: Math.max(1, max),
    value: 1,
    disabled: soldOut,
  });
  const button = el('button', {
    type: 'submit',
    class: 'primary',
    disabled: soldOut,
    text: soldOut ? 'Sold out' : 'Book',
  });
  const form = el('form', { class: 'tier-form' }, [
    el('label', { for: inputId, text: 'Quantity' }),
    input,
    button,
  ]);
  const runBooking = createSubmissionGuard();

  form.addEventListener('submit', async (submitEvent) => {
    submitEvent.preventDefault();
    const quantity = Number(input.value);
    const validationMessage = validateTicketQuantity(tier, quantity);
    if (validationMessage) {
      message.textContent = validationMessage;
      return;
    }

    await runBooking(async () => {
      message.textContent = '';
      button.disabled = true;
      try {
        const user = await session.getCurrentUser();
        if (!user) {
          location.assign(authPageUrl('/login', currentEventPath(event.id)));
          return;
        }
        if (user.role !== 'attendee') {
          message.textContent = 'Booking tickets is available only to attendee accounts.';
          return;
        }

        const booking = await api.createBooking({ tierId: tier.id, quantity });
        showCheckout(event, tier, booking);
      } catch (error) {
        if (error?.status === 401 || error?.code === 'UNAUTHENTICATED') {
          location.assign(authPageUrl('/login', currentEventPath(event.id)));
        } else if (error?.code === 'SOLD_OUT') {
          await showEvent(bookingErrorMessage(error));
        } else {
          message.textContent = bookingErrorMessage(error);
          button.disabled = false;
        }
      } finally {
        if (button.isConnected) button.disabled = soldOut;
      }
    });
  });

  return el('li', { class: 'tier' }, [
    tierInfo,
    form,
    message,
  ]);
}

function showCheckout(event, tier, booking) {
  const checkout = document.querySelector('#checkout');
  clear(checkout);

  const timer = el('p', { class: 'countdown', role: 'status', text: '' });
  const errorBox = el('p', { role: 'alert', class: 'error', text: '' });
  const select = el('select', { id: 'card', name: 'card' }, [
    el('option', { value: 'tok_success', text: 'Test card that works' }),
    el('option', { value: 'tok_declined', text: 'Test card that is declined' }),
  ]);
  const payButton = el('button', {
    type: 'submit',
    class: 'primary',
    text: `Pay ${formatMoney(booking.amountCents)}`,
  });
  const form = el('form', { class: 'pay-form' }, [
    el('label', { for: 'card', text: 'Payment method (test only, no real cards)' }),
    select,
    payButton,
  ]);
  const holdUntil = Date.parse(booking.holdUntil);
  let paymentInProgress = false;

  function tick() {
    if (!Number.isFinite(holdUntil)) {
      timer.textContent = 'No display estimate is available. Payment availability is determined by the server.';
      return;
    }
    const seconds = remainingSeconds(holdUntil);
    if (seconds === 0) {
      clearCountdownTimer();
      timer.textContent = 'Display estimate ended; payment availability is determined by the server.';
    } else {
      timer.textContent = `Display-only hold estimate: ${formatCountdown(seconds)}`;
    }
  }

  tick();
  if (Number.isFinite(holdUntil) && remainingSeconds(holdUntil) > 0) {
    countdownTimer = setInterval(tick, 1000);
  }

  form.addEventListener('submit', async (submitEvent) => {
    submitEvent.preventDefault();
    if (paymentInProgress) return;
    errorBox.textContent = '';
    paymentInProgress = true;
    payButton.disabled = true;
    try {
      const paid = await api.pay(booking.reference, select.value);
      clearCountdownTimer();
      showConfirmation(event, tier, paid);
    } catch (error) {
      if (error?.status === 401 || error?.code === 'UNAUTHENTICATED') {
        location.assign(authPageUrl('/login', currentEventPath(event.id)));
      } else {
        errorBox.textContent = bookingErrorMessage(error, 'payment');
        payButton.disabled = false;
      }
    } finally {
      paymentInProgress = false;
    }
  });

  checkout.append(
    el('h2', { text: 'Checkout' }),
    el('p', { text: `${booking.quantity} × ${tier.name} for ${event.title}` }),
    el('p', { class: 'price', text: `Total ${formatMoney(booking.amountCents)}` }),
    el('p', { class: 'meta', text: `Booking reference ${booking.reference}` }),
    timer,
    form,
    errorBox,
  );
  checkout.scrollIntoView({ behavior: 'smooth' });
}

function showConfirmation(event, tier, booking) {
  clear(page);
  page.append(
    el('h1', { text: 'You are booked' }),
    el('p', { text: `${booking.quantity} × ${tier.name} for ${event.title}` }),
    el('p', { class: 'price', text: `Paid ${formatMoney(booking.amountCents)}` }),
    el('p', { text: `Reference: ${booking.reference}` }),
    el('p', {}, [el('a', { href: '/tickets', text: 'View My Tickets' })]),
    el('p', {}, [el('a', { href: '/', text: 'Back to all events' })]),
  );
}

export const pageReady = !eventId
  ? showError('No event was chosen.')
  : showEvent();

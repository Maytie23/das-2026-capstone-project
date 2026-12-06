import * as api from '../api.js';
import { authPageUrl } from '../authForm.js';
import { renderBookingList } from '../bookingUi.js';
import { session } from '../session.js';
import { clear, el } from '../ui.js';

const status = document.querySelector('#ticket-status');
const list = document.querySelector('#ticket-list');

function showMessage(message, link) {
  clear(list);
  status.textContent = message;
  if (link) {
    list.append(el('li', {}, [el('a', { href: link.href, text: link.text })]));
  }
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
    if (result.bookings.length === 0) {
      clear(list);
      status.textContent = 'You do not have any bookings yet.';
      list.append(el('li', {}, [el('a', { href: '/', text: 'Browse events' })]));
      return;
    }
    const count = renderBookingList(list, result.bookings);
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

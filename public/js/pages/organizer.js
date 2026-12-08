import * as api from '../api.js';
import { session } from '../session.js';
import { clear, el, formatDate, formatMoney } from '../ui.js';
import {
  eventActionErrorMessage,
  renderOrganizerEvent,
  validateEventInput,
  validateTierInput,
  parsePriceToCents,
} from '../organizerUi.js';

const status = document.querySelector('#organizer-status');
const eventList = document.querySelector('#organizer-events');
const createForm = document.querySelector('#create-event-form');
const createMessage = document.querySelector('#create-event-message');
const createSection = document.querySelector('#create-event-section');
const reservationsSection = document.querySelector('#organizer-reservations-section');
const reservationsStatus = document.querySelector('#organizer-reservations-status');
const reservationsList = document.querySelector('#organizer-reservations');
const createButton = createForm.querySelector('button[type="submit"]');
let eventCount = 0;

function formValues(form, names) {
  return Object.fromEntries(names.map((name) => [name, form.querySelector(`[name="${name}"]`).value]));
}

function showRedirectForAuth(error) {
  if (error?.status === 401 || error?.code === 'UNAUTHENTICATED') {
    location.assign('/login');
    return true;
  }
  return false;
}

function createGuardedSubmit(form, button, handler) {
  let busy = false;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    button.disabled = true;
    try {
      await handler();
    } finally {
      busy = false;
      button.disabled = false;
    }
  });
}

async function loadEvents(notice = '') {
  status.textContent = 'Loading your events…';
  clear(eventList);
  eventCount = 0;
  try {
    const result = await api.listMyEvents();
    if (!Array.isArray(result.events)) {
      status.textContent = 'The server returned an invalid event list.';
      return;
    }
    clear(eventList);
    eventCount = 0;
    if (result.events.length === 0) {
      status.textContent = notice
        ? `${notice} You have not created any events yet.`
        : 'You have not created any events yet.';
      return;
    }
    for (const event of result.events) {
      eventCount += 1;
      eventList.append(renderOrganizerEvent(event, {
        createTierForm,
        publishForm,
        unpublishForm,
        actionMessage,
      }));
    }
    status.textContent = notice ? `${notice} ${eventCount} event(s).` : `${eventCount} event(s)`;
  } catch (error) {
    if (showRedirectForAuth(error)) return;
    status.textContent = error?.code === 'NETWORK_ERROR'
      ? 'Could not connect to the server. Check your connection and try again.'
      : 'We could not load your events. Please try again.';
  }
}

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? formatDate(value)
    : 'Unavailable';
}

function renderReservation(booking) {
  return el('li', { class: 'ticket-card' }, [
    el('h3', { text: booking.event?.title || 'Event details unavailable' }),
    el('p', { class: 'meta', text: `Booking reference: ${booking.reference}` }),
    el('p', { text: `Ticket tier: ${booking.tierName || 'Unavailable'}` }),
    el('p', { text: `Quantity: ${booking.quantity}` }),
    el('p', { class: 'price', text: `Amount: ${Number.isSafeInteger(booking.amountCents) ? formatMoney(booking.amountCents) : 'Unavailable'}` }),
    el('p', { class: 'booking-status', text: `Status: ${booking.status || 'Unavailable'}` }),
    el('p', { class: 'meta', text: `Created: ${validDate(booking.createdAt)}` }),
    booking.paidAt
      ? el('p', { class: 'meta', text: `Paid: ${validDate(booking.paidAt)}` })
      : null,
  ]);
}

async function loadReservations() {
  reservationsStatus.textContent = 'Loading reservations…';
  clear(reservationsList);
  try {
    const result = await api.listMyReservations();
    if (!Array.isArray(result.bookings)) {
      reservationsStatus.textContent = 'The server returned an invalid reservations list.';
      return;
    }
    if (result.bookings.length === 0) {
      reservationsStatus.textContent = 'No reservations for your events yet.';
      return;
    }
    reservationsList.append(...result.bookings.map(renderReservation));
    reservationsStatus.textContent = `${result.bookings.length} reservation(s)`;
  } catch (error) {
    if (showRedirectForAuth(error)) return;
    reservationsStatus.textContent = error?.code === 'NETWORK_ERROR'
      ? 'Could not connect to the server. Check your connection and try again.'
      : 'We could not load reservations. Please try again.';
  }
}

function actionMessage() {
  return el('p', { class: 'error organizer-action-message', role: 'alert', text: '' });
}

function refreshAfterAction(message) {
  return loadEvents(message);
}

function createTierForm(event) {
  const message = actionMessage();
  const formId = `tier-form-${eventCount}`;
  const form = el('form', { class: 'organizer-form tier-create-form', id: formId }, [
    el('h4', { text: 'Add a ticket tier' }),
    el('div', { class: 'field' }, [
      el('label', { for: `${formId}-name`, text: 'Tier name' }),
      el('input', { id: `${formId}-name`, name: 'name', required: true, maxlength: 100 }),
    ]),
    el('div', { class: 'field' }, [
      el('label', { for: `${formId}-price`, text: 'Price (₦)' }),
      el('input', {
        id: `${formId}-price`,
        name: 'price',
        type: 'text',
        inputmode: 'decimal',
        autocomplete: 'off',
        required: true,
        placeholder: 'e.g. 1250.50',
      }),
    ]),
    el('div', { class: 'field' }, [
      el('label', { for: `${formId}-capacity`, text: 'Capacity' }),
      el('input', { id: `${formId}-capacity`, name: 'capacity', type: 'number', min: 1, step: 1, required: true }),
    ]),
    el('button', { type: 'submit', class: 'primary', text: 'Add tier' }),
    message,
  ]);
  const button = form.querySelector('button[type="submit"]');

  createGuardedSubmit(form, button, async () => {
    message.textContent = '';
    const input = formValues(form, ['name', 'price', 'capacity']);
    const validationMessage = validateTierInput(input);
    if (validationMessage) {
      message.textContent = validationMessage;
      return;
    }
    try {
      await api.createTier(event.id, {
        name: input.name.trim(),
        priceCents: parsePriceToCents(input.price),
        capacity: Number(input.capacity),
      });
      await refreshAfterAction('Ticket tier added.');
    } catch (error) {
      if (showRedirectForAuth(error)) return;
      message.textContent = eventActionErrorMessage(error, 'tier');
    }
  });
  return form;
}

function publishForm(event, hasTiers) {
  const message = el('p', {
    class: 'status publish-guidance',
    text: hasTiers ? '' : 'Add at least one ticket tier before publishing.',
  });
  const button = el('button', {
    type: 'submit',
    class: 'primary',
    disabled: !hasTiers,
    text: 'Publish event',
  });
  const form = el('form', { class: 'event-action-form publish-event-form' }, [button, message]);
  createGuardedSubmit(form, button, async () => {
    try {
      const result = await api.publishEvent(event.id);
      if (result.status !== 'published') {
        message.textContent = 'The server did not confirm that the event was published.';
        await loadEvents();
        return;
      }
      await refreshAfterAction('Event published.');
    } catch (error) {
      if (showRedirectForAuth(error)) return;
      message.textContent = eventActionErrorMessage(error, 'publish');
    }
  });
  return form;
}

function unpublishForm(event) {
  const message = actionMessage();
  const button = el('button', { type: 'submit', text: 'Unpublish event' });
  const form = el('form', { class: 'event-action-form unpublish-event-form' }, [button, message]);
  createGuardedSubmit(form, button, async () => {
    try {
      const result = await api.unpublishEvent(event.id);
      if (result.status !== 'draft') {
        message.textContent = 'The server did not confirm that the event was unpublished.';
        await loadEvents();
        return;
      }
      await refreshAfterAction('Event unpublished.');
    } catch (error) {
      if (showRedirectForAuth(error)) return;
      message.textContent = eventActionErrorMessage(error, 'unpublish');
    }
  });
  return form;
}

createGuardedSubmit(createForm, createButton, async () => {
  createMessage.textContent = '';
  const input = formValues(createForm, ['title', 'city', 'venue', 'startsAt']);
  const validationMessage = validateEventInput(input);
  if (validationMessage) {
    createMessage.textContent = validationMessage;
    return;
  }

  try {
    const created = await api.createEvent({
      title: input.title.trim(),
      city: input.city.trim(),
      venue: input.venue.trim(),
      startsAt: new Date(input.startsAt).toISOString(),
    });
    if (created.status !== 'draft') {
      createMessage.textContent = 'The server did not create the event as a draft.';
      await loadEvents();
      return;
    }
    createForm.reset();
    await loadEvents();
    createMessage.textContent = 'Event created as a draft.';
  } catch (error) {
    if (showRedirectForAuth(error)) return;
    createMessage.textContent = eventActionErrorMessage(error, 'create');
  }
});

async function initializeDashboard() {
  status.textContent = 'Checking your organizer session…';
  try {
    const user = await session.getCurrentUser();
    if (!user) {
      location.assign('/login');
      return;
    }
    if (user.role !== 'organizer') {
      clear(eventList);
      clear(reservationsList);
      createSection.hidden = true;
      reservationsSection.hidden = true;
      status.textContent = 'The Organizer Dashboard is available only to organizer accounts.';
      return;
    }
    await Promise.all([loadEvents(), loadReservations()]);
  } catch {
    clear(eventList);
    clear(reservationsList);
    createSection.hidden = true;
    reservationsSection.hidden = true;
    status.textContent = 'Could not verify your session. Refresh the page or log in again.';
  }
}

export const dashboardReady = initializeDashboard();

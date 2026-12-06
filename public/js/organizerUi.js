import { el, formatDate, formatMoney } from './ui.js';

export function validateEventInput({ title, city, startsAt }, now = Date.now()) {
  if ([title, city, startsAt].some((value) => typeof value !== 'string' || value.trim() === '')) {
    return 'Enter an event title, city and date/time.';
  }
  const timestamp = Date.parse(startsAt);
  if (!Number.isFinite(timestamp)) return 'Enter a valid event date and time.';
  if (timestamp <= now) return 'Choose a date and time in the future.';
  return null;
}

export function parsePriceToCents(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;

  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const cents = whole * 100 + fraction;
  return Number.isSafeInteger(whole) && Number.isSafeInteger(cents) ? cents : null;
}

export function validateTierInput({ name, price, capacity }) {
  if (typeof name !== 'string' || name.trim() === '') return 'Enter a ticket tier name.';
  const priceCents = parsePriceToCents(price);
  if (priceCents === null) return 'Enter a non-negative price with no more than two decimal places.';
  if (typeof capacity !== 'string' || !/^[1-9]\d*$/.test(capacity.trim())) {
    return 'Capacity must be a positive whole number.';
  }
  const capacityNumber = Number(capacity);
  if (!Number.isSafeInteger(capacityNumber)) return 'Capacity must be a positive whole number.';
  return null;
}

export function eventActionErrorMessage(error, action) {
  switch (error?.code) {
    case 'UNAUTHENTICATED':
      return 'Your session has expired. Log in again to continue.';
    case 'FORBIDDEN':
      return 'You are not authorized to manage this event.';
    case 'NOT_FOUND':
      return 'This event could not be found. Refresh the dashboard and try again.';
    case 'INVALID_STATE':
      return action === 'publish'
        ? 'Add at least one ticket tier before publishing this event.'
        : 'This event cannot be changed in its current state.';
    case 'VALIDATION':
      return 'Check the entered values and try again.';
    case 'NETWORK_ERROR':
      return 'Could not connect to the server. Check your connection and try again.';
    default:
      return 'We could not complete that event change. Please try again.';
  }
}

export function renderOrganizerEvent(event, actions) {
  const published = event.status === 'published';
  const tiers = Array.isArray(event.tiers) ? event.tiers : [];
  const tierList = el('ul', { class: 'organizer-tier-list' });

  if (tiers.length === 0) {
    tierList.append(el('li', { class: 'meta', text: 'No ticket tiers yet.' }));
  } else {
    tierList.append(...tiers.map((tier) => el('li', { class: 'organizer-tier' }, [
      el('h4', { text: tier.name }),
      el('p', { class: 'meta', text: `Price: ${formatMoney(tier.priceCents)}` }),
      el('p', { class: 'meta', text: `Capacity: ${tier.capacity}` }),
      el('p', { class: 'meta', text: `Sold: ${tier.sold}` }),
      el('p', { class: 'meta', text: `Seats left: ${tier.seatsLeft}` }),
    ])));
  }

  const statusText = published ? 'Published' : 'Draft';
  const dateText = typeof event.startsAt === 'string' && Number.isFinite(Date.parse(event.startsAt))
    ? formatDate(event.startsAt)
    : 'Date unavailable';
  const children = [
    el('h2', { text: event.title }),
    el('p', { class: 'meta', text: [event.city, event.venue].filter(Boolean).join(' · ') }),
    el('p', { class: 'meta', text: dateText }),
    el('p', { class: `event-status ${published ? 'published' : 'draft'}`, text: `Status: ${statusText}` }),
    el('h3', { text: 'Ticket tiers' }),
    tierList,
  ];

  if (!published) {
    const form = actions.createTierForm(event);
    children.push(form, actions.actionMessage(), actions.publishForm(event, tiers.length > 0));
  } else {
    children.push(actions.actionMessage(), actions.unpublishForm(event));
  }

  return el('li', { class: 'organizer-event' }, children);
}

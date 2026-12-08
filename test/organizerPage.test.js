import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

const descriptors = new Map(
  ['document', 'location', 'sessionStorage', 'fetch'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]),
);

let state;
const storageValues = new Map();
const storage = {
  getItem(key) { return storageValues.get(key) ?? null; },
  setItem(key, value) { storageValues.set(key, value); },
  removeItem(key) { storageValues.delete(key); },
};

class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.className = '';
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this._text = '';
  }

  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  get textContent() {
    return [this._text, ...this.children.map((child) => child.textContent)].join('');
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
    if (name === 'value') this.value = String(value);
    if (name === 'disabled') this.disabled = true;
    if (name === 'hidden') this.hidden = true;
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  scrollIntoView() {}
  reset() {
    for (const input of this.findAll((node) => node.tagName === 'input')) input.value = '';
  }

  findAll(predicate) {
    const result = [];
    const visit = (node) => {
      if (predicate(node)) result.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return result;
  }

  querySelector(selector) {
    const match = this.findAll((node) => {
      if (selector.startsWith('[name="')) {
        return node.attributes.name === selector.slice(7, -2);
      }
      if (selector.startsWith('#')) return node.attributes.id === selector.slice(1);
      if (selector.startsWith('.')) return node.className.split(/\s+/).includes(selector.slice(1));
      if (selector === 'button[type="submit"]') {
        return node.tagName === 'button' && node.attributes.type === 'submit';
      }
      return false;
    })[0];
    return match ?? null;
  }

  async dispatch(name, event = {}) {
    const listener = this.listeners[name];
    if (listener) {
      await listener({ preventDefault() {}, ...event });
    }
  }
}

function makeInput(name, id) {
  const input = new FakeNode('input');
  input.setAttribute('name', name);
  input.setAttribute('id', id);
  return input;
}

function installDashboard() {
  const status = new FakeNode('p');
  const eventList = new FakeNode('ul');
  const createMessage = new FakeNode('p');
  const createForm = new FakeNode('form');
  for (const name of ['title', 'city', 'venue', 'startsAt']) createForm.append(makeInput(name, name));
  const submit = new FakeNode('button');
  submit.setAttribute('type', 'submit');
  createForm.append(submit);
  const createSection = new FakeNode('section');
  createSection.append(createForm);
  const reservationsSection = new FakeNode('section');
  const reservationsStatus = new FakeNode('p');
  const reservationsList = new FakeNode('ul');
  const bySelector = new Map([
    ['#organizer-status', status],
    ['#organizer-events', eventList],
    ['#create-event-form', createForm],
    ['#create-event-message', createMessage],
    ['#create-event-section', createSection],
    ['#organizer-reservations-section', reservationsSection],
    ['#organizer-reservations-status', reservationsStatus],
    ['#organizer-reservations', reservationsList],
  ]);
  const assigned = [];
  globalThis.document = {
    querySelector(selector) { return bySelector.get(selector) ?? null; },
    createElement(tag) { return new FakeNode(tag); },
  };
  globalThis.location = { assign(path) { assigned.push(path); } };
  return {
    status,
    eventList,
    createForm,
    createMessage,
    createSection,
    reservationsSection,
    reservationsStatus,
    reservationsList,
    assigned,
  };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function eventFixture(overrides = {}) {
  return {
    id: 'event-1',
    title: 'Organizer Gala',
    city: 'Lagos',
    venue: 'Hall',
    startsAt: '2027-01-15T18:00:00.000Z',
    status: 'draft',
    tiers: [],
    ...overrides,
  };
}

globalThis.sessionStorage = storage;
globalThis.fetch = async (path, options = {}) => {
  if (path === '/api/auth/me') {
    return response(state.me.body, state.me.status);
  }
  if (path === '/api/my/reservations') {
    state.reservationsRequests += 1;
    if (state.reservations.gate) await state.reservations.gate;
    return response(state.reservations.body, state.reservations.status);
  }
  if (path === '/api/my/events') {
    state.listRequests += 1;
    return response(state.list.body, state.list.status);
  }
  if (path === '/api/events' && options.method === 'POST') {
    state.createRequests += 1;
    const input = JSON.parse(options.body);
    state.createBodies.push(input);
    if (state.createGate) await state.createGate;
    if (state.createError) return response(state.createError.body, state.createError.status);
    const created = eventFixture({ ...input, id: `event-${state.createRequests}` });
    state.list.body.events.unshift(created);
    return response(created, 201);
  }
  const tierMatch = /^\/api\/events\/([^/]+)\/tiers$/.exec(path);
  if (tierMatch && options.method === 'POST') {
    state.tierRequests += 1;
    const input = JSON.parse(options.body);
    state.tierBodies.push(input);
    const event = state.list.body.events.find((item) => item.id === decodeURIComponent(tierMatch[1]));
    if (!event) return response({ error: { code: 'NOT_FOUND' } }, 404);
    const tier = {
      id: `tier-${state.tierRequests}`,
      ...input,
      sold: 0,
      seatsLeft: input.capacity,
    };
    event.tiers.push(tier);
    return response(tier, 201);
  }
  const actionMatch = /^\/api\/events\/([^/]+)\/(publish|unpublish)$/.exec(path);
  if (actionMatch && options.method === 'POST') {
    const event = state.list.body.events.find((item) => item.id === decodeURIComponent(actionMatch[1]));
    if (!event) return response({ error: { code: 'NOT_FOUND' } }, 404);
    const status = actionMatch[2] === 'publish' ? 'published' : 'draft';
    if (status === 'published' && event.tiers.length === 0) {
      return response({ error: { code: 'INVALID_STATE' } }, 409);
    }
    event.status = status;
    return response(event);
  }
  throw new Error(`Unexpected request: ${path}`);
};

function initialState({
  role = 'organizer',
  events = [],
  meStatus = 200,
  listStatus = 200,
  reservations = { bookings: [] },
  reservationsStatus = 200,
  reservationsGate = null,
} = {}) {
  state = {
    me: { status: meStatus, body: { id: 'organizer-1', name: 'Owner', email: 'owner@example.test', role } },
    list: { status: listStatus, body: { events } },
    reservations: { status: reservationsStatus, body: reservations, gate: reservationsGate },
    reservationsRequests: 0,
    listRequests: 0,
    createRequests: 0,
    createBodies: [],
    tierRequests: 0,
    tierBodies: [],
    createError: null,
    createGate: null,
  };
}

async function loadDashboard() {
  return import(`../public/js/pages/organizer.js?case=${Math.random()}`);
}

function text(node) { return node.textContent; }

after(() => {
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

describe('Organizer Dashboard page', () => {
  it('loads multiple owned draft and published events with their ticket tier details', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    initialState({
      events: [
        eventFixture({
          tiers: [{ id: 'tier-1', name: 'General', priceCents: 125050, capacity: 20, sold: 7, seatsLeft: 13 }],
        }),
        eventFixture({
          id: 'event-2',
          title: 'Published Summit',
          status: 'published',
          tiers: [{ id: 'tier-2', name: 'VIP', priceCents: 500000, capacity: 10, sold: 4, seatsLeft: 6 }],
        }),
      ],
    });
    const page = installDashboard();
    await (await loadDashboard()).dashboardReady;

    assert.equal(page.eventList.children.length, 2);
    assert.match(text(page.status), /2 event/);
    assert.match(text(page.eventList), /Status: Draft/);
    assert.match(text(page.eventList), /Status: Published/);
    assert.match(text(page.eventList), /₦1,250\.50/);
    assert.match(text(page.eventList), /Capacity: 20/);
    assert.match(text(page.eventList), /Sold: 7/);
    assert.match(text(page.eventList), /Seats left: 13/);
    assert.equal(page.eventList.querySelector('.tier-create-form') !== null, true);
    assert.equal(page.eventList.querySelector('.event-action-form') !== null, true);
    assert.match(text(page.reservationsStatus), /No reservations for your events yet/);
  });

  it('shows an empty state and prevents visitors, attendees and expired sessions from managing events', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    initialState();
    const empty = installDashboard();
    await (await loadDashboard()).dashboardReady;
    assert.match(text(empty.status), /not created any events/);
    assert.equal(empty.eventList.children.length, 0);

    initialState({ role: 'attendee', events: [eventFixture()] });
    const attendee = installDashboard();
    await (await loadDashboard()).dashboardReady;
    assert.match(text(attendee.status), /only to organizer accounts/);
    assert.equal(attendee.createSection.hidden, true);
    assert.equal(attendee.eventList.children.length, 0);
    assert.equal(state.listRequests, 0);
    assert.equal(state.reservationsRequests, 0);

    initialState({ meStatus: 401 });
    const visitor = installDashboard();
    await (await loadDashboard()).dashboardReady;
    assert.deepEqual(visitor.assigned, ['/login']);
    assert.equal(storage.getItem('event-ticketing-token'), null);
  });

  it('loads owned reservation details and shows loading and safe error states', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    let releaseReservations;
    const reservationsGate = new Promise((resolve) => {
      releaseReservations = resolve;
    });
    initialState({
      reservations: {
        bookings: [{
          reference: 'BK-OWNER',
          event: { title: 'Organizer Gala' },
          tierName: 'General',
          quantity: 2,
          amountCents: 250100,
          status: 'paid',
          createdAt: '2027-01-01T10:00:00.000Z',
          paidAt: '2027-01-01T10:01:00.000Z',
          userId: 'private-attendee-id',
          chargeId: 'private-charge-id',
        }],
      },
      reservationsGate,
    });
    const page = installDashboard();
    const loaded = (await loadDashboard()).dashboardReady;
    await Promise.resolve();
    assert.match(text(page.reservationsStatus), /Loading reservations/);
    releaseReservations();
    await loaded;

    assert.match(text(page.reservationsStatus), /1 reservation/);
    assert.match(text(page.reservationsList), /BK-OWNER/);
    assert.match(text(page.reservationsList), /Organizer Gala/);
    assert.match(text(page.reservationsList), /General/);
    assert.match(text(page.reservationsList), /2/);
    assert.match(text(page.reservationsList), /₦2,501/);
    assert.match(text(page.reservationsList), /Status: paid/);
    assert.match(text(page.reservationsList), /Created:/);
    assert.match(text(page.reservationsList), /Paid:/);
    assert.doesNotMatch(text(page.reservationsList), /private-attendee-id|private-charge-id/);

    initialState({ reservationsStatus: 500, reservations: { error: { code: 'INTERNAL_ERROR', message: 'private stack detail' } } });
    const failed = installDashboard();
    await (await loadDashboard()).dashboardReady;
    assert.match(text(failed.reservationsStatus), /could not load reservations/i);
    assert.doesNotMatch(text(failed.reservationsStatus), /private stack detail/);
  });

  it('creates an event using validated fields and refreshes it as a draft', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    initialState();
    const page = installDashboard();
    await (await loadDashboard()).dashboardReady;
    page.createForm.querySelector('[name="title"]').value = 'New Event';
    page.createForm.querySelector('[name="city"]').value = 'Lagos';
    page.createForm.querySelector('[name="venue"]').value = 'Main Hall';
    page.createForm.querySelector('[name="startsAt"]').value = '2027-01-15T18:00';

    await page.createForm.dispatch('submit');

    assert.equal(state.createRequests, 1);
    assert.deepEqual(state.createBodies[0], {
      title: 'New Event',
      city: 'Lagos',
      venue: 'Main Hall',
      startsAt: new Date('2027-01-15T18:00').toISOString(),
    });
    assert.equal(page.eventList.children.length, 1);
    assert.match(text(page.eventList), /Status: Draft/);
    assert.match(text(page.createMessage), /created as a draft/);
    assert.equal(state.listRequests, 2);
  });

  it('rejects invalid event fields locally and prevents duplicate creates in flight', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    initialState();
    const page = installDashboard();
    await (await loadDashboard()).dashboardReady;
    page.createForm.querySelector('[name="title"]').value = 'Missing date';
    page.createForm.querySelector('[name="city"]').value = 'Lagos';
    await page.createForm.dispatch('submit');
    assert.equal(state.createRequests, 0);
    assert.match(text(page.createMessage), /date\/time/);

    page.createForm.querySelector('[name="startsAt"]').value = '2027-01-15T18:00';
    let release;
    state.createGate = new Promise((resolve) => { release = resolve; });
    const first = page.createForm.dispatch('submit');
    const second = page.createForm.dispatch('submit');
    await Promise.resolve();
    assert.equal(state.createRequests, 1);
    release();
    await Promise.all([first, second]);
    assert.equal(state.createRequests, 1);
  });

  it('adds a tier with cents conversion, publishes, then unpublishes using returned server state', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    initialState({ events: [eventFixture()] });
    const page = installDashboard();
    await (await loadDashboard()).dashboardReady;

    const draftCard = page.eventList.children[0];
    const tierForm = draftCard.querySelector('.tier-create-form');
    tierForm.querySelector('[name="name"]').value = 'General';
    tierForm.querySelector('[name="price"]').value = '1250.50';
    tierForm.querySelector('[name="capacity"]').value = '20';
    await tierForm.dispatch('submit');
    assert.equal(state.tierRequests, 1);
    assert.deepEqual(state.tierBodies[0], { name: 'General', priceCents: 125050, capacity: 20 });
    assert.match(text(page.eventList), /Seats left: 20/);

    const publishForm = page.eventList.children[0].querySelector('.event-action-form');
    assert.equal(publishForm.querySelector('button[type="submit"]').disabled, false);
    await publishForm.dispatch('submit');
    assert.equal(state.list.body.events[0].status, 'published');
    assert.match(text(page.status), /Event published/);
    assert.equal(page.eventList.children[0].querySelector('.unpublish-event-form') !== null, true);
    assert.equal(page.eventList.children[0].querySelector('.tier-create-form'), null);

    const refreshedUnpublishForm = page.eventList.children[0].querySelector('.event-action-form');
    await refreshedUnpublishForm.dispatch('submit');
    assert.equal(state.list.body.events[0].status, 'draft');
    assert.match(text(page.status), /Event unpublished/);
    assert.equal(page.eventList.children[0].querySelector('.tier-create-form') !== null, true);
  });

  it('requires a tier before publish and reports server/network failures without internal details', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    initialState({ events: [eventFixture()] });
    const page = installDashboard();
    await (await loadDashboard()).dashboardReady;
    const publish = page.eventList.children[0].querySelector('.event-action-form');
    assert.equal(publish.querySelector('button[type="submit"]').disabled, true);
    assert.match(text(publish), /at least one ticket tier/);

    state.list.status = 500;
    state.list.body = { error: { code: 'INTERNAL_ERROR', message: 'private stack details' } };
    await (await loadDashboard()).dashboardReady;
    assert.match(text(page.status), /could not load your events/);
    assert.doesNotMatch(text(page.status), /private stack details/);
  });
});

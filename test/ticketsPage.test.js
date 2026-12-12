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

function makeNode(tag) {
  return {
    tag,
    children: [],
    attributes: {},
    textContent: '',
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener() {},
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
      }
    },
  };
}

function installPage() {
  const status = makeNode('p');
  const list = makeNode('ul');
  const assigned = [];
  globalThis.document = {
    querySelector(selector) {
      return selector === '#ticket-status' ? status : list;
    },
    createElement: makeNode,
    createElementNS(namespace, tag) {
      const node = makeNode(tag);
      node.namespace = namespace;
      return node;
    },
  };
  globalThis.location = { assign: (path) => assigned.push(path) };
  return { status, list, assigned };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

async function loadPage() {
  return import(`../public/js/pages/tickets.js?case=${Math.random()}`);
}

globalThis.sessionStorage = storage;
globalThis.fetch = async (path) => {
  if (path === '/api/auth/me') {
    if (state.me.status !== 200) return response(state.me.body, state.me.status);
    return response(state.me.body);
  }
  if (path === '/api/bookings') {
    state.bookingRequests = (state.bookingRequests ?? 0) + 1;
    if (state.bookings.throw) throw new Error('transport detail');
    return response(state.bookings.body, state.bookings.status);
  }
  if (/^\/api\/bookings\/[^/]+\/ticket-token$/.test(path)) {
    state.ticketRequests = (state.ticketRequests ?? 0) + 1;
    if (state.ticketToken?.throw) throw new Error('private transport detail');
    return response(state.ticketToken?.body ?? {
      token: 'eyJyZWZlcmVuY2UiOiJBRkJDMjM0NSIsImlzc3VlZEF0IjoxfQ.YWJj',
    }, state.ticketToken?.status ?? 200);
  }
  throw new Error(`Unexpected request: ${path}`);
};

after(() => {
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

describe('My Tickets page', () => {
  it('loads and renders multiple backend bookings for the verified attendee', async () => {
    storageValues.set('event-ticketing-token', 'attendee-token');
    state = {
      me: { status: 200, body: { id: 'a1', name: 'Attendee', email: 'a@example.test', role: 'attendee' } },
      bookings: {
        status: 200,
        body: {
          bookings: [
            {
              reference: 'BK-1',
              event: { title: 'First Event', city: 'Lagos', venue: 'Hall', startsAt: '2027-01-02T18:00:00Z' },
              tierName: 'General',
              quantity: 2,
              amountCents: 500_000,
              status: 'paid',
            },
            {
              reference: 'BK-2',
              event: { title: 'Second Event', city: 'Abuja', venue: 'Arena', startsAt: '2027-02-02T18:00:00Z' },
              tierName: 'Balcony',
              quantity: 1,
              amountCents: 125_050,
              status: 'pending',
            },
          ],
        },
      },
    };
    const page = installPage();
    await (await loadPage()).pageReady;
    const rendered = page.list.children.map((node) => JSON.stringify(node));

    assert.match(page.status.textContent, /2 booking/);
    assert.equal(page.list.children.length, 2);
    assert.equal(state.ticketRequests, 1);
    assert.match(rendered[0], /BK-1/);
    assert.match(rendered[0], /First Event/);
    assert.match(rendered[0], /₦5,000/);
    assert.match(rendered[0], /Paid/);
    assert.match(rendered[0], /Signed ticket QR code/);
    assert.doesNotMatch(rendered[0], /1750000000000|Attendee|a@example\.test/);
    assert.match(rendered[1], /BK-2/);
    assert.match(rendered[1], /₦1,250.50/);
    assert.match(rendered[1], /Payment pending/);
    assert.doesNotMatch(rendered[1], /ticket-qr|Signed ticket QR code/);
  });

  it('keeps booking details visible when ticket-token retrieval fails or is malformed', async () => {
    for (const ticketToken of [
      { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'private details' } } },
      { status: 200, body: { token: 123 } },
      { throw: true },
    ]) {
      storageValues.set('event-ticketing-token', 'attendee-token');
      state = {
        me: { status: 200, body: { id: 'a1', name: 'Attendee', email: 'a@example.test', role: 'attendee' } },
        bookings: {
          status: 200,
          body: {
            bookings: [{
              reference: 'BK-1',
              event: { title: 'First Event', startsAt: '2027-01-02T18:00:00Z' },
              tierName: 'General',
              quantity: 1,
              amountCents: 500_000,
              status: 'paid',
            }],
          },
        },
        ticketToken,
      };
      const page = installPage();
      await (await loadPage()).pageReady;

      const rendered = JSON.stringify(page.list.children[0]);
      assert.match(rendered, /First Event/);
      assert.match(rendered, /QR ticket is temporarily unavailable/);
      assert.doesNotMatch(rendered, /private details|private transport detail/);
      assert.match(page.status.textContent, /1 booking/);
    }
  });

  it('shows a helpful empty state with a link back to events', async () => {
    storageValues.set('event-ticketing-token', 'attendee-token');
    state = {
      me: { status: 200, body: { id: 'a1', name: 'Attendee', email: 'a@example.test', role: 'attendee' } },
      bookings: { status: 200, body: { bookings: [] } },
    };
    const page = installPage();
    await (await loadPage()).pageReady;

    assert.match(page.status.textContent, /do not have any bookings/);
    assert.equal(page.list.children[0].children[0].attributes.href, '/');
    assert.equal(page.list.children[0].children[0].textContent, 'Browse events');
  });

  it('clears expired credentials and redirects to login with a safe tickets return target', async () => {
    storageValues.set('event-ticketing-token', 'expired-token');
    state = {
      me: { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Expired' } } },
      bookings: { status: 200, body: { bookings: [] } },
    };
    const page = installPage();
    await (await loadPage()).pageReady;

    assert.equal(storage.getItem('event-ticketing-token'), null);
    assert.deepEqual(page.assigned, ['/login?returnTo=%2Ftickets']);
    assert.equal(page.list.children.length, 0);
  });

  it('does not request bookings for organizers and reports booking API failures safely', async () => {
    storageValues.set('event-ticketing-token', 'organizer-token');
    state = {
      me: { status: 200, body: { id: 'o1', name: 'Organizer', email: 'o@example.test', role: 'organizer' } },
      bookings: { status: 200, body: { bookings: [] } },
    };
    const organizerPage = installPage();
    await (await loadPage()).pageReady;
    assert.match(organizerPage.status.textContent, /only to attendee accounts/);
    assert.equal(state.bookingRequests ?? 0, 0);

    storageValues.set('event-ticketing-token', 'attendee-token');
    state = {
      me: { status: 200, body: { id: 'a1', name: 'Attendee', email: 'a@example.test', role: 'attendee' } },
      bookings: { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'private details' } } },
    };
    const failedPage = installPage();
    await (await loadPage()).pageReady;
    assert.match(failedPage.status.textContent, /could not load your tickets/);
    assert.doesNotMatch(failedPage.status.textContent, /private details/);
  });

  it('shows a forbidden response as an authorization error without rendering bookings', async () => {
    storageValues.set('event-ticketing-token', 'attendee-token');
    state = {
      me: { status: 200, body: { id: 'a1', name: 'Attendee', email: 'a@example.test', role: 'attendee' } },
      bookings: { status: 403, body: { error: { code: 'FORBIDDEN', message: 'private details' } } },
    };
    const page = installPage();
    await (await loadPage()).pageReady;

    assert.match(page.status.textContent, /Only attendee accounts/);
    assert.equal(page.list.children.length, 0);
    assert.doesNotMatch(page.status.textContent, /private details/);
  });
});

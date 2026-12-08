import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

const globalDescriptors = new Map(
  ['document', 'location', 'sessionStorage', 'fetch', 'window'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]),
);

function makeNode(tag) {
  return {
    tag,
    children: [],
    attributes: {},
    className: '',
    textContent: '',
    hidden: false,
    disabled: false,
    listeners: new Map(),
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    addEventListener(name, callback) {
      this.listeners.set(name, callback);
    },
  };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function descendants(node) {
  return node.children.flatMap((child) =>
    typeof child === 'string' ? [] : [child, ...descendants(child)]);
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail('Timed out waiting for the event page refresh');
}

after(() => {
  for (const [key, descriptor] of globalDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

describe('event page offer expiry', () => {
  it('refreshes an initially expired offer once and removes stale actions', async () => {
    const page = makeNode('main');
    let eventRequests = 0;
    let waitlistRequests = 0;
    let resolveRefresh;
    globalThis.document = {
      title: '',
      querySelector(selector) {
        return selector === '#checkout' ? makeNode('section') : page;
      },
      createElement: makeNode,
    };
    globalThis.location = { search: '?id=event-1' };
    globalThis.sessionStorage = {
      getItem: () => 'attendee-token',
      setItem() {},
      removeItem() {},
    };
    globalThis.window = { addEventListener() {} };
    globalThis.fetch = async (path) => {
      if (path === '/api/events/event-1') {
        eventRequests += 1;
        if (eventRequests === 2) {
          return new Promise((resolve) => {
            resolveRefresh = resolve;
          });
        }
        return response({
          id: 'event-1',
          title: 'Test Event',
          city: 'Lagos',
          venue: 'Test Hall',
          startsAt: '2027-01-01T18:00:00.000Z',
          tiers: [{ id: 'tier-1', name: 'General', priceCents: 50000, seatsLeft: 0 }],
        });
      }
      if (path === '/api/auth/me') {
        return response({ id: 'attendee-1', name: 'Attendee', email: 'a@example.test', role: 'attendee' });
      }
      if (path === '/api/waitlist') {
        waitlistRequests += 1;
        return response({
          entries: [],
          offers: [{
            id: 'offer-1',
            tierId: 'tier-1',
            status: 'active',
            quantity: 1,
            expiresAt: '2000-01-01T00:00:00.000Z',
          }],
        });
      }
      throw new Error(`Unexpected request: ${path}`);
    };

    const pageModule = await import(`../public/js/pages/event.js?expired-offer=${Math.random()}`);
    await pageModule.pageReady;
    await waitFor(() => eventRequests === 2 && typeof resolveRefresh === 'function');

    const staleButtons = descendants(page).filter((node) =>
      node.tag === 'button' && ['Accept Offer', 'Decline Offer'].includes(node.textContent));
    assert.equal(staleButtons.length, 2);
    assert.ok(staleButtons.every((button) => button.hidden && button.disabled));

    resolveRefresh(response({
      id: 'event-1',
      title: 'Test Event',
      city: 'Lagos',
      venue: 'Test Hall',
      startsAt: '2027-01-01T18:00:00.000Z',
      tiers: [{ id: 'tier-1', name: 'General', priceCents: 50000, seatsLeft: 0 }],
    }));
    await waitFor(() => waitlistRequests === 2);
    await waitFor(() => {
      const buttons = descendants(page).filter((node) =>
        node.tag === 'button' && ['Accept Offer', 'Decline Offer'].includes(node.textContent));
      return buttons.length === 2 && buttons.every((button) => button.hidden && button.disabled);
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(eventRequests, 2);
    assert.ok(descendants(page).some((node) => node.textContent === 'Offer has expired'));
  });
});

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';

const descriptors = new Map(
  ['document', 'location', 'sessionStorage', 'fetch'].map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]),
);

let state;
const storedValues = new Map();
const storage = {
  getItem(key) { return storedValues.get(key) ?? null; },
  setItem(key, value) { storedValues.set(key, value); },
  removeItem(key) { storedValues.delete(key); },
};

class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.disabled = false;
    this.hidden = false;
    this._text = '';
  }

  set textContent(value) {
    this._text = String(value);
    this.replaceChildren();
  }

  get textContent() {
    return this._text + this.children
      .map((child) => typeof child === 'string' ? child : child.textContent)
      .join('');
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
    if (name === 'class') this.className = value;
    if (name === 'disabled') this.disabled = true;
    if (name === 'hidden') this.hidden = true;
  }

  append(...children) {
    for (const child of children) {
      if (typeof child !== 'string') child.parentNode = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  addEventListener(name, listener) {
    this.listeners.set(name, listener);
  }

  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    }
  }

  findAll(predicate) {
    const result = [];
    const visit = (node) => {
      if (predicate(node)) result.push(node);
      for (const child of node.children) {
        if (typeof child !== 'string') visit(child);
      }
    };
    visit(this);
    return result;
  }

  async dispatch(name) {
    const listener = this.listeners.get(name);
    if (listener) await listener({ preventDefault() {} });
  }
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function installPage() {
  const status = new FakeNode('p');
  const list = new FakeNode('ul');
  const assigned = [];
  globalThis.document = {
    querySelector(selector) {
      return selector === '#ticket-status' ? status : list;
    },
    createElement(tag) {
      return new FakeNode(tag);
    },
  };
  globalThis.location = { assign: (path) => assigned.push(path) };
  return { status, list, assigned };
}

globalThis.sessionStorage = storage;
globalThis.fetch = async (path, options = {}) => {
  if (path === '/api/auth/me') {
    return response({ id: 'attendee-1', name: 'Attendee', email: 'a@example.test', role: 'attendee' });
  }
  if (path === '/api/bookings') {
    return response({ bookings: [state.booking] });
  }
  if (path === '/api/waitlist') return response({ entries: [], offers: [] });

  if (path.endsWith('/cancellation-preview') && options.method === 'GET') {
    state.previewRequests += 1;
    return state.preview;
  }
  if (path.endsWith('/cancel') && options.method === 'POST') {
    state.cancelRequests += 1;
    state.cancelOptions.push(options);
    if (state.cancelGate) await state.cancelGate;
    if (state.cancelResponses.length) return state.cancelResponses.shift();
    return state.cancel;
  }
  throw new Error(`Unexpected request: ${path}`);
};

async function loadTickets() {
  return import(`../public/js/pages/tickets.js?cancellation=${Math.random()}`);
}

function initialState({
  status = 'paid',
  preview = response({ reference: 'BK-1', status: 'paid', refundAmountCents: 1250 }),
  cancel = response({
    reference: 'BK-1',
    status: 'refunded',
    refundAmountCents: 1250,
    refundedAt: '2027-01-01T00:00:00.000Z',
  }),
} = {}) {
  storedValues.set('event-ticketing-token', 'attendee-token');
  state = {
    booking: {
      reference: 'BK-1',
      eventId: 'event-1',
      tierId: 'tier-1',
      event: { title: 'Test Event', city: 'Lagos', venue: 'Hall', startsAt: '2027-01-15T18:00:00.000Z' },
      tierName: 'General',
      quantity: 1,
      amountCents: 1250,
      status,
    },
    preview,
    cancel,
    previewRequests: 0,
    cancelRequests: 0,
    cancelResponses: [],
    cancelOptions: [],
    cancelGate: null,
  };
}

function button(page, text) {
  return page.list.findAll((node) => node.tagName === 'button' && node.textContent === text)[0];
}

after(() => {
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

describe('My Tickets cancellation flow', () => {
  it('previews before confirmation, prevents duplicate submission, and shows the refund result', async () => {
    initialState();
    const page = installPage();
    await (await loadTickets()).pageReady;

    await button(page, 'Review cancellation').dispatch('click');
    assert.equal(state.previewRequests, 1);
    assert.equal(state.cancelRequests, 0);
    assert.match(page.list.textContent, /Refund preview: ₦12\.50/);
    assert.match(page.list.textContent, /first cancellation uses the server/);

    let releaseCancellation;
    state.cancelGate = new Promise((resolve) => {
      releaseCancellation = resolve;
    });
    const confirmButton = button(page, 'Confirm cancellation');
    const first = confirmButton.dispatch('click');
    const second = confirmButton.dispatch('click');
    await Promise.resolve();
    assert.equal(state.cancelRequests, 1);
    releaseCancellation();
    await Promise.all([first, second]);

    assert.equal(state.cancelRequests, 1);
    assert.match(page.list.textContent, /Status: Refunded/);
    assert.match(page.list.textContent, /Refund amount: ₦12\.50/);
  });

  it('shows a changed amount and requires another explicit confirmation', async () => {
    for (const { initialAmount, updatedAmount, finalStatus } of [
      { initialAmount: 101, updatedAmount: 50, finalStatus: 'refunded' },
      { initialAmount: 50, updatedAmount: 0, finalStatus: 'cancelled' },
    ]) {
      initialState({
        preview: response({ reference: 'BK-1', status: 'paid', refundAmountCents: initialAmount }),
      });
      state.cancelResponses = [
        response({
          error: {
            code: 'REFUND_AMOUNT_CHANGED',
            message: 'The refund amount has changed.',
            refundAmountCents: updatedAmount,
          },
        }, 409),
        response({
          reference: 'BK-1',
          status: finalStatus,
          refundAmountCents: updatedAmount,
          refundedAt: '2027-01-01T00:00:00.000Z',
        }),
      ];
      const page = installPage();
      await (await loadTickets()).pageReady;
      await button(page, 'Review cancellation').dispatch('click');

      const confirmButton = button(page, 'Confirm cancellation');
      await confirmButton.dispatch('click');
      assert.equal(state.cancelRequests, 1);
      assert.equal(JSON.parse(state.cancelOptions[0].body).expectedRefundAmountCents, initialAmount);
      assert.match(page.list.textContent, new RegExp(`Updated refund preview: ₦${updatedAmount === 0 ? '0' : `${(updatedAmount / 100).toFixed(2)}`}`));
      assert.match(page.list.textContent, /review the updated amount and confirm again/i);
      assert.equal(confirmButton.disabled, false);
      assert.equal(confirmButton.textContent, 'Confirm cancellation');

      await confirmButton.dispatch('click');
      assert.equal(state.cancelRequests, 2);
      assert.equal(JSON.parse(state.cancelOptions[1].body).expectedRefundAmountCents, updatedAmount);
      assert.match(page.list.textContent, new RegExp(`Status: ${finalStatus === 'refunded' ? 'Refunded' : 'Cancelled'}`));
      assert.match(page.list.textContent, new RegExp(`Refund amount: ₦${updatedAmount === 0 ? '0' : `${(updatedAmount / 100).toFixed(2)}`}`));
    }
  });

  it('shows a zero-refund preview and permits retry after a gateway failure', async () => {
    initialState({
      status: 'pending',
      preview: response({ reference: 'BK-1', status: 'pending', refundAmountCents: 0 }),
      cancel: response({ error: { code: 'REFUND_FAILED', message: 'Refund failed' } }, 502),
    });
    const page = installPage();
    await (await loadTickets()).pageReady;

    await button(page, 'Review cancellation').dispatch('click');
    assert.match(page.list.textContent, /Refund preview: ₦0/);
    assert.equal(state.cancelRequests, 0);

    const confirmButton = button(page, 'Confirm cancellation');
    await confirmButton.dispatch('click');
    assert.match(page.list.textContent, /refund failed and your booking is unchanged/i);
    assert.equal(confirmButton.disabled, false);
    assert.equal(confirmButton.textContent, 'Retry cancellation');

    state.cancel = response({
      reference: 'BK-1',
      status: 'cancelled',
      refundAmountCents: 0,
    });
    await confirmButton.dispatch('click');
    assert.equal(state.cancelRequests, 2);
    assert.match(page.list.textContent, /Status: Cancelled/);
    assert.match(page.list.textContent, /Refund amount: ₦0/);
  });

  it('reports server-side event-start and expiry errors without submitting cancellation', async () => {
    for (const code of ['EVENT_STARTED', 'BOOKING_EXPIRED']) {
      initialState({
        preview: response({ error: { code, message: 'Not available' } }, 409),
      });
      const page = installPage();
      await (await loadTickets()).pageReady;
      await button(page, 'Review cancellation').dispatch('click');
      assert.equal(state.cancelRequests, 0);
      assert.equal(button(page, 'Review cancellation').disabled, true);
      assert.match(page.list.textContent, code === 'EVENT_STARTED' ? /event has started/i : /booking has expired/i);
    }
  });
});

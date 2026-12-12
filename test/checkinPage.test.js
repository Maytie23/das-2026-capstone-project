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
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.focused = false;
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
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
    if (name === 'value') this.value = String(value);
    if (name === 'disabled') this.disabled = true;
    if (name === 'hidden') this.hidden = true;
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  focus() { this.focused = true; }

  async dispatch(name, event = {}) {
    const listener = this.listeners[name];
    if (listener) await listener({ preventDefault() {}, ...event });
  }
}

function installPage() {
  const nodes = new Map([
    ['#checkin-access-status', new FakeNode('p')],
    ['#checkin-content', new FakeNode('section')],
    ['#checkin-form', new FakeNode('form')],
    ['#checkin-event-id', new FakeNode('input')],
    ['#checkin-token', new FakeNode('input')],
    ['#checkin-status', new FakeNode('p')],
    ['#checkin-submit', new FakeNode('button')],
    ['#checkin-clear', new FakeNode('button')],
  ]);
  nodes.get('#checkin-content').hidden = true;
  const assigned = [];
  globalThis.document = {
    querySelector(selector) { return nodes.get(selector) ?? null; },
    createElement(tag) { return new FakeNode(tag); },
  };
  globalThis.location = { assign(path) { assigned.push(path); } };
  return { nodes, assigned };
}

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function setStaffState(overrides = {}) {
  storageValues.set('event-ticketing-token', 'staff-session-token');
  state = {
    meStatus: 200,
    me: { id: 'staff-1', name: 'Door Staff', email: 'staff@example.test', role: 'staff' },
    checkInStatus: 200,
    checkIn: {
      reference: 'BK123456',
      eventId: 'event-1',
      status: 'checked_in',
      checkedInAt: '2027-01-15T12:00:00.000Z',
    },
    calls: [],
    ...overrides,
  };
}

async function loadPage() {
  return import(`../public/js/pages/checkin.js?case=${Math.random()}`);
}

globalThis.sessionStorage = storage;
globalThis.fetch = async (path, options = {}) => {
  if (path === '/api/auth/me') {
    return response(
      state.meStatus === 200 ? state.me : { error: { code: 'UNAUTHENTICATED', message: 'Not signed in' } },
      state.meStatus,
    );
  }
  if (path === '/api/checkin') {
    state.calls.push({ path, options });
    if (state.gate) await state.gate;
    if (state.networkFailure) throw new Error('private transport detail');
    return response(state.checkIn, state.checkInStatus);
  }
  throw new Error(`Unexpected request: ${path}`);
};

after(() => {
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

describe('staff check-in page', () => {
  it('verifies staff access and submits keyboard-wedge text through the authenticated API', async () => {
    setStaffState();
    const page = installPage();
    await (await loadPage()).pageReady;

    assert.equal(page.nodes.get('#checkin-content').hidden, false);
    assert.match(page.nodes.get('#checkin-access-status').textContent, /Staff account verified/);
    const eventInput = page.nodes.get('#checkin-event-id');
    const tokenInput = page.nodes.get('#checkin-token');
    eventInput.value = ' event-1 ';
    tokenInput.value = 'signed-token-entered-by-scanner';
    await page.nodes.get('#checkin-form').dispatch('submit');

    assert.equal(state.calls.length, 1);
    assert.equal(state.calls[0].path, '/api/checkin');
    assert.equal(state.calls[0].options.method, 'POST');
    assert.equal(state.calls[0].options.headers.Authorization, 'Bearer staff-session-token');
    assert.deepEqual(JSON.parse(state.calls[0].options.body), {
      eventId: 'event-1',
      token: 'signed-token-entered-by-scanner',
    });
    assert.match(page.nodes.get('#checkin-status').textContent, /Success: booking BK123456 checked in/);
    assert.match(page.nodes.get('#checkin-status').textContent, /15 Jan 2027/);
    assert.doesNotMatch(page.nodes.get('#checkin-status').textContent, /staff@example\.test|Door Staff/);
  });

  it('keeps access hidden for non-staff and redirects an expired session to login', async () => {
    setStaffState({
      me: { id: 'attendee-1', name: 'Attendee', email: 'attendee@example.test', role: 'attendee' },
    });
    let page = installPage();
    await (await loadPage()).pageReady;
    assert.equal(page.nodes.get('#checkin-content').hidden, true);
    assert.match(page.nodes.get('#checkin-access-status').textContent, /Staff accounts only/);
    assert.equal(state.calls.length, 0);

    setStaffState({ meStatus: 401 });
    page = installPage();
    await (await loadPage()).pageReady;
    assert.equal(page.nodes.get('#checkin-content').hidden, true);
    assert.deepEqual(page.assigned, ['/login?returnTo=%2Fcheckin']);
    assert.equal(storage.getItem('event-ticketing-token'), null);
  });

  it('displays safe feedback for invalid, wrong-event, unassigned, ineligible, duplicate, and rate-limited results', async () => {
    const cases = [
      [400, { code: 'INVALID' }, /invalid or belongs to a different event/],
      [403, { code: 'FORBIDDEN' }, /not assigned to this event/],
      [409, { code: 'INVALID_STATE' }, /not eligible/],
      [409, { code: 'ALREADY_CHECKED_IN', checkedInAt: '2027-01-15T12:00:00.000Z' }, /Already checked in.*15 Jan 2027/],
      [429, { code: 'RATE_LIMITED' }, /Too many check-in attempts/],
    ];

    for (const [status, error, expected] of cases) {
      setStaffState({
        checkInStatus: status,
        checkIn: { error: { ...error, message: 'backend details must not be shown' } },
      });
      const page = installPage();
      await (await loadPage()).pageReady;
      page.nodes.get('#checkin-event-id').value = 'event-1';
      page.nodes.get('#checkin-token').value = 'signed-token';
      await page.nodes.get('#checkin-form').dispatch('submit');
      const message = page.nodes.get('#checkin-status').textContent;
      assert.match(message, expected);
      assert.doesNotMatch(message, /backend details|signed-token/);
    }
  });

  it('prevents duplicate submissions while loading and lets staff clear for the next attendee', async () => {
    let release;
    setStaffState({
      gate: new Promise((resolve) => { release = resolve; }),
    });
    const page = installPage();
    await (await loadPage()).pageReady;
    page.nodes.get('#checkin-event-id').value = 'event-1';
    page.nodes.get('#checkin-token').value = 'signed-token';

    const firstSubmit = page.nodes.get('#checkin-form').dispatch('submit');
    await Promise.resolve();
    assert.equal(page.nodes.get('#checkin-submit').disabled, true);
    assert.equal(page.nodes.get('#checkin-clear').disabled, true);
    assert.match(page.nodes.get('#checkin-submit').textContent, /Checking in/);
    await page.nodes.get('#checkin-form').dispatch('submit');
    assert.equal(state.calls.length, 1);

    release();
    await firstSubmit;
    assert.equal(page.nodes.get('#checkin-submit').disabled, false);
    assert.equal(page.nodes.get('#checkin-submit').textContent, 'Check in attendee');

    page.nodes.get('#checkin-token').value = 'next-token';
    await page.nodes.get('#checkin-clear').dispatch('click');
    assert.equal(page.nodes.get('#checkin-token').value, '');
    assert.equal(page.nodes.get('#checkin-token').focused, true);
  });

  it('reports network errors safely and redirects when the check-in API reports an expired session', async () => {
    setStaffState({ networkFailure: true });
    let page = installPage();
    await (await loadPage()).pageReady;
    page.nodes.get('#checkin-event-id').value = 'event-1';
    page.nodes.get('#checkin-token').value = 'signed-token';
    await page.nodes.get('#checkin-form').dispatch('submit');
    assert.match(page.nodes.get('#checkin-status').textContent, /Could not connect/);
    assert.doesNotMatch(page.nodes.get('#checkin-status').textContent, /private transport detail/);

    setStaffState({
      checkInStatus: 401,
      checkIn: { error: { code: 'UNAUTHENTICATED', message: 'Expired' } },
    });
    page = installPage();
    await (await loadPage()).pageReady;
    page.nodes.get('#checkin-event-id').value = 'event-1';
    page.nodes.get('#checkin-token').value = 'signed-token';
    await page.nodes.get('#checkin-form').dispatch('submit');
    assert.deepEqual(page.assigned, ['/login?returnTo=%2Fcheckin']);
    assert.equal(storage.getItem('event-ticketing-token'), null);
  });
});

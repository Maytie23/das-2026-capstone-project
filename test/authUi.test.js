import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  authenticationErrorMessage,
  authPageUrl,
  createSignupPayload,
  destinationForUser,
  getAuthenticatedDestination,
  safeReturnTo,
  validateSignupFields,
} from '../public/js/authForm.js';
import { initializeNavigation, navigationItemsForUser } from '../public/js/navigation.js';

const validSignup = {
  name: ' Ada ',
  email: ' ada@example.test ',
  password: 'password-123',
  confirmPassword: 'password-123',
};

describe('signup and login form behavior', () => {
  it('requires fields, validates email and password length, and confirms matching passwords', () => {
    assert.equal(validateSignupFields({ ...validSignup, name: '  ' }), 'Complete all required fields.');
    assert.equal(validateSignupFields({ ...validSignup, email: 'not-an-email' }), 'Enter a valid email address.');
    assert.equal(validateSignupFields({ ...validSignup, password: 'short', confirmPassword: 'short' }), 'Password must be between 8 and 200 characters.');
    assert.equal(validateSignupFields({ ...validSignup, confirmPassword: 'different-password' }), 'Passwords do not match.');
  });

  it('defaults signup requests to attendee and excludes password confirmation', () => {
    assert.deepEqual(createSignupPayload(validSignup), {
      name: 'Ada',
      email: 'ada@example.test',
      password: 'password-123',
      role: 'attendee',
    });
    assert.equal(validateSignupFields(validSignup), null);
  });

  it('supports organizer registration while rejecting unsupported browser-selected roles', () => {
    const organizer = { ...validSignup, role: 'organizer' };
    assert.equal(validateSignupFields(organizer), null);
    assert.equal(createSignupPayload(organizer).role, 'organizer');
    assert.equal(validateSignupFields({ ...validSignup, role: 'staff' }), 'Choose attendee or organizer.');
  });

  it('shows generic invalid-credential feedback and maps safe authentication errors', () => {
    assert.equal(
      authenticationErrorMessage({ code: 'INVALID_CREDENTIALS' }, 'login'),
      'Email or password is incorrect.',
    );
    assert.equal(
      authenticationErrorMessage({ code: 'EMAIL_TAKEN' }, 'signup'),
      'An account with that email already exists. Try logging in.',
    );
    assert.match(authenticationErrorMessage({ code: 'NETWORK_ERROR' }, 'login'), /connection/);
    assert.match(authenticationErrorMessage({ code: 'INTERNAL_ERROR' }, 'login'), /try again/);
  });

  it('redirects authenticated users based on the backend user and leaves visitors on auth pages', async () => {
    let checks = 0;
    assert.equal(
      await getAuthenticatedDestination(async () => {
        checks += 1;
        return { role: 'organizer' };
      }),
      '/organizer',
    );
    assert.equal(await getAuthenticatedDestination(async () => null), null);
    assert.equal(checks, 1);
  });

  it('does not silently hide session verification failures on authentication pages', async () => {
    await assert.rejects(
      getAuthenticatedDestination(async () => {
        throw new Error('network unavailable');
      }),
      /network unavailable/,
    );
    assert.equal(
      authenticationErrorMessage({ code: 'NETWORK_ERROR' }, 'login'),
      'Could not connect to the server. Check your connection and try again.',
    );
  });

  it('accepts only safe internal event or tickets return destinations', () => {
    assert.equal(safeReturnTo('/event?id=evt-1'), '/event?id=evt-1');
    assert.equal(safeReturnTo('/event?id=event%2Fone'), '/event?id=event%2Fone');
    assert.equal(safeReturnTo('/tickets'), '/tickets');
    assert.equal(safeReturnTo('/checkin'), '/checkin');
    assert.equal(safeReturnTo('https://attacker.example/event?id=evt-1'), null);
    assert.equal(safeReturnTo('//attacker.example/event?id=evt-1'), null);
    assert.equal(safeReturnTo('/event?next=//attacker.example'), null);
    assert.equal(safeReturnTo('/event?id=evt-1\\@attacker.example'), null);
    assert.equal(authPageUrl('/login', '/event?id=evt-1'), '/login?returnTo=%2Fevent%3Fid%3Devt-1');
    assert.equal(authPageUrl('/login', '/checkin'), '/login?returnTo=%2Fcheckin');
    assert.equal(destinationForUser({ role: 'attendee' }, '/event?id=evt-1'), '/event?id=evt-1');
    assert.equal(destinationForUser({ role: 'attendee' }, '/checkin'), '/tickets');
    assert.equal(destinationForUser({ role: 'organizer' }, '/event?id=evt-1'), '/organizer');
    assert.equal(destinationForUser({ role: 'staff' }, '/checkin'), '/checkin');
  });
});

describe('role-aware navigation', () => {
  it('shows only public authentication links to visitors', () => {
    assert.deepEqual(navigationItemsForUser(null), [
      { label: 'Events', href: '/' },
      { label: 'Log in', href: '/login' },
      { label: 'Sign up', href: '/signup' },
    ]);
  });

  it('shows attendee or organizer destinations without granting authorization', () => {
    assert.deepEqual(navigationItemsForUser({ role: 'attendee' }), [
      { label: 'Events', href: '/' },
      { label: 'My Tickets', href: '/tickets' },
      { label: 'Log out', action: 'logout' },
    ]);
    assert.deepEqual(navigationItemsForUser({ role: 'organizer' }), [
      { label: 'Events', href: '/' },
      { label: 'Organizer Dashboard', href: '/organizer' },
      { label: 'Log out', action: 'logout' },
    ]);
    assert.equal(destinationForUser({ role: 'attendee' }), '/tickets');
    assert.equal(destinationForUser({ role: 'organizer' }), '/organizer');
    assert.deepEqual(navigationItemsForUser({ role: 'staff' }), [
      { label: 'Events', href: '/' },
      { label: 'Staff Check-in', href: '/checkin' },
      { label: 'Log out', action: 'logout' },
    ]);
  });

  it('replaces stale links after session verification fails and never renders a cached role', async () => {
    const originalDocument = globalThis.document;
    const createdNodes = [];
    const nav = {
      children: [{ textContent: 'Organizer Dashboard' }],
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
    };
    globalThis.document = {
      createElement(tag) {
        const node = {
          tag,
          attributes: {},
          children: [],
          listeners: {},
          setAttribute(name, value) { this.attributes[name] = value; },
          append(...children) { this.children.push(...children); },
          addEventListener(name, listener) { this.listeners[name] = listener; },
        };
        createdNodes.push(node);
        return node;
      },
    };

    try {
      let verified = 0;
      await initializeNavigation({
        document: { querySelector: () => nav },
        activeSession: {
          async getCurrentUser() {
            verified += 1;
            throw new Error('network unavailable');
          },
        },
        location: { assign() {} },
      });

      const rendered = nav.children.map((node) => node.textContent);
      assert.equal(verified, 1);
      assert.deepEqual(rendered.slice(0, 3), ['Events', 'Log in', 'Sign up']);
      assert.match(rendered[3], /Could not verify your session/);
      assert.equal(rendered.includes('Organizer Dashboard'), false);
      assert.ok(createdNodes.length > 0);
    } finally {
      if (originalDocument === undefined) delete globalThis.document;
      else globalThis.document = originalDocument;
    }
  });

  it('uses the verified attendee role and logout clears the session before navigating', async () => {
    const originalDocument = globalThis.document;
    let cleared = false;
    let assignedPath;
    const nav = {
      children: [],
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
    };
    globalThis.document = {
      createElement(tag) {
        return {
          tag,
          attributes: {},
          children: [],
          listeners: {},
          setAttribute(name, value) { this.attributes[name] = value; },
          append(...children) { this.children.push(...children); },
          addEventListener(name, listener) { this.listeners[name] = listener; },
        };
      },
    };

    try {
      await initializeNavigation({
        document: { querySelector: () => nav },
        activeSession: {
          async getCurrentUser() {
            return { id: 'attendee-1', role: 'attendee' };
          },
          clear() { cleared = true; },
        },
        location: { assign(path) { assignedPath = path; } },
      });

      const labels = nav.children.map((node) => node.textContent);
      assert.deepEqual(labels, ['Events', 'My Tickets', 'Log out']);
      assert.equal(labels.includes('Organizer Dashboard'), false);
      nav.children[2].listeners.click();
      assert.equal(cleared, true);
      assert.equal(assignedPath, '/');
    } finally {
      if (originalDocument === undefined) delete globalThis.document;
      else globalThis.document = originalDocument;
    }
  });
});

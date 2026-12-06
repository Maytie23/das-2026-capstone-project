import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import {
  bookingAccessMessage,
  bookingCard,
  bookingErrorMessage,
  bookingStatusLabel,
  createSubmissionGuard,
  renderBookingList,
  validateTicketQuantity,
} from '../public/js/bookingUi.js';

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

globalThis.document = {
  createElement(tag) {
    return {
      tag,
      children: [],
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      addEventListener() {},
    };
  },
};

after(() => {
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else delete globalThis.document;
});

function nodeText(node) {
  return [node.textContent ?? '', ...(node.children ?? []).map(nodeText)].join(' ');
}

describe('attendee booking UI helpers', () => {
  it('shows booking controls only to visitors with no authenticated account or attendees', () => {
    assert.equal(bookingAccessMessage(null, false), null);
    assert.equal(bookingAccessMessage({ role: 'attendee' }, false), null);
    assert.match(bookingAccessMessage({ role: 'organizer' }, false), /attendee accounts/);
    assert.match(bookingAccessMessage({ role: 'staff' }, false), /attendee accounts/);
    assert.match(bookingAccessMessage(null, true), /Could not verify your session/);
  });

  it('validates quantities against available seats and the existing limit of ten', () => {
    const tier = { id: 'tier-1', seatsLeft: 12 };
    assert.equal(validateTicketQuantity(tier, 10), null);
    assert.match(validateTicketQuantity(tier, 11), /between 1 and 10/);
    assert.match(validateTicketQuantity({ ...tier, seatsLeft: 2 }, 3), /between 1 and 2/);
    assert.match(validateTicketQuantity(tier, 0), /between 1 and 10/);
    assert.match(validateTicketQuantity({ ...tier, seatsLeft: 0 }, 1), /not available/);
    assert.match(validateTicketQuantity(null, 1), /not available/);
  });

  it('prevents a second booking submission while the first is still pending', async () => {
    const guard = createSubmissionGuard();
    let release;
    let actions = 0;
    const pending = guard(async () => {
      actions += 1;
      await new Promise((resolve) => { release = resolve; });
    });

    assert.equal(await guard(async () => { actions += 1; }), false);
    assert.equal(actions, 1);
    release();
    assert.equal(await pending, true);
    assert.equal(await guard(async () => { actions += 1; }), true);
    assert.equal(actions, 2);
  });

  it('renders multiple attendee bookings with cents formatted as money and safe text', () => {
    const bookings = [
      {
        reference: 'BK-1',
        event: { title: '<script>not html</script>', startsAt: '2027-01-02T18:00:00Z', city: 'Lagos', venue: 'Hall' },
        tierName: 'General',
        quantity: 2,
        amountCents: 500_000,
        status: 'paid',
      },
      {
        reference: 'BK-2',
        event: { title: 'Second Event' },
        tierName: 'Balcony',
        quantity: 1,
        amountCents: 125_050,
        status: 'pending',
      },
    ];
    const list = {
      children: [],
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
    };

    assert.equal(renderBookingList(list, bookings), 2);
    assert.equal(list.children.length, 2);
    assert.match(nodeText(list.children[0]), /₦5,000/);
    assert.match(nodeText(list.children[0]), /Status: Paid/);
    assert.match(nodeText(list.children[0]), /<script>not html<\/script>/);
    assert.match(nodeText(list.children[1]), /₦1,250\.50/);
    assert.match(nodeText(list.children[1]), /Payment pending/);
  });

  it('renders the empty list and maps API failures to safe user-facing messages', () => {
    const list = {
      children: [bookingCard({ reference: 'old', amountCents: 0 })],
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
    };
    assert.equal(renderBookingList(list, []), 0);
    assert.deepEqual(list.children, []);
    assert.equal(bookingStatusLabel('paid'), 'Paid');
    assert.match(bookingErrorMessage({ code: 'SOLD_OUT' }), /sold out/);
    assert.match(bookingErrorMessage({ code: 'PAYMENT_DECLINED' }, 'payment'), /declined/);
    assert.match(bookingErrorMessage({ code: 'NETWORK_ERROR' }), /connection/);
    assert.doesNotMatch(bookingErrorMessage(new Error('private stack trace')), /private stack trace/);
  });
});

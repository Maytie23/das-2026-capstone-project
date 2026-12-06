import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import {
  eventActionErrorMessage,
  parsePriceToCents,
  renderOrganizerEvent,
  validateEventInput,
  validateTierInput,
} from '../public/js/organizerUi.js';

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

describe('organizer dashboard helpers', () => {
  it('validates required event fields and future date values', () => {
    const now = Date.parse('2026-12-06T00:00:00.000Z');
    const valid = { title: ' Gala ', city: ' Lagos ', venue: '', startsAt: '2027-01-15T18:00' };
    assert.equal(validateEventInput(valid, now), null);
    assert.match(validateEventInput({ ...valid, title: ' ' }, now), /title, city and date\/time/);
    assert.match(validateEventInput({ ...valid, startsAt: 'not-a-date' }, now), /valid event date/);
    assert.match(validateEventInput({ ...valid, startsAt: '2026-12-05T18:00:00Z' }, now), /future/);
  });

  it('converts only safe, non-negative currency values with at most two decimal places', () => {
    assert.equal(parsePriceToCents('0'), 0);
    assert.equal(parsePriceToCents('1250'), 125000);
    assert.equal(parsePriceToCents('1250.5'), 125050);
    assert.equal(parsePriceToCents('1250.50'), 125050);
    for (const invalid of ['-1', '1.001', '1.', '.25', '1,000', 'NaN', '90071992547409.92', '']) {
      assert.equal(parsePriceToCents(invalid), null, `expected ${invalid} to be rejected`);
    }
  });

  it('validates tier names, whole-cent prices and positive safe capacities', () => {
    assert.equal(validateTierInput({ name: ' General ', price: '1250.50', capacity: '20' }), null);
    assert.match(validateTierInput({ name: '', price: '1', capacity: '1' }), /tier name/);
    assert.match(validateTierInput({ name: 'General', price: '-2', capacity: '1' }), /non-negative price/);
    assert.match(validateTierInput({ name: 'General', price: '2.001', capacity: '1' }), /no more than two/);
    for (const capacity of ['0', '-1', '1.5', 'Infinity', '9007199254740992']) {
      assert.match(
        validateTierInput({ name: 'General', price: '1.00', capacity }),
        /positive whole number/,
      );
    }
  });

  it('renders draft and published events with tier counts and matching management actions', () => {
    const actions = {
      createTierForm: () => ({ textContent: 'add tier form' }),
      publishForm: (_event, eligible) => ({ textContent: eligible ? 'publish enabled' : 'publish disabled' }),
      unpublishForm: () => ({ textContent: 'unpublish form' }),
      actionMessage: () => ({ textContent: 'action message' }),
    };
    const draft = renderOrganizerEvent({
      title: 'Draft event',
      city: 'Lagos',
      venue: 'Hall',
      startsAt: '2027-01-15T18:00:00.000Z',
      status: 'draft',
      tiers: [{
        name: 'General',
        priceCents: 125050,
        capacity: 20,
        sold: 7,
        seatsLeft: 13,
      }],
    }, actions);
    const published = renderOrganizerEvent({
      title: 'Published event',
      city: 'Abuja',
      startsAt: '2027-02-15T18:00:00.000Z',
      status: 'published',
      tiers: [],
    }, actions);

    assert.match(nodeText(draft), /Status: Draft/);
    assert.match(nodeText(draft), /₦1,250\.50/);
    assert.match(nodeText(draft), /Capacity: 20/);
    assert.match(nodeText(draft), /Sold: 7/);
    assert.match(nodeText(draft), /Seats left: 13/);
    assert.match(nodeText(draft), /publish enabled/);
    assert.match(nodeText(published), /Status: Published/);
    assert.match(nodeText(published), /unpublish form/);
    assert.doesNotMatch(nodeText(published), /add tier form/);
  });

  it('maps publish prerequisites and server errors to safe messages', () => {
    assert.match(eventActionErrorMessage({ code: 'INVALID_STATE' }, 'publish'), /at least one ticket tier/);
    assert.match(eventActionErrorMessage({ code: 'FORBIDDEN' }, 'tier'), /not authorized/);
    assert.match(eventActionErrorMessage({ code: 'NETWORK_ERROR' }, 'create'), /connection/);
    assert.doesNotMatch(eventActionErrorMessage(new Error('private stack')), /private stack/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketTokenSigner } from '../src/lib/ticketToken.js';
import { signToken, verifyToken } from '../src/lib/token.js';

const TICKET_SECRET = 'ticket-signing-secret-for-tests-0001';
const LOGIN_SECRET = 'login-signing-secret-for-tests-0001';

describe('ticket signing', () => {
  it('signs and verifies only the booking reference and issued-at timestamp', () => {
    const signer = createTicketTokenSigner(TICKET_SECRET, { now: () => new Date(1_750_000_000_000) });
    const token = signer.sign('ABCD2345');

    assert.deepEqual(signer.verify(token), {
      reference: 'ABCD2345',
      issuedAt: 1_750_000_000_000,
    });
    assert.deepEqual(JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')), {
      reference: 'ABCD2345',
      issuedAt: 1_750_000_000_000,
    });
    assert.equal(token.split('.').length, 2);
  });

  it('rejects a modified payload and a modified signature', () => {
    const signer = createTicketTokenSigner(TICKET_SECRET, { now: () => 1_750_000_000_000 });
    const token = signer.sign('ABCD2345');
    const [payload, signature] = token.split('.');
    const changedPayload = Buffer.from(
      JSON.stringify({ reference: 'WXYZ2345', issuedAt: 1_750_000_000_000 }),
    ).toString('base64url');
    const changedSignature = `${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`;

    assert.equal(signer.verify(`${changedPayload}.${signature}`), null);
    assert.equal(signer.verify(`${payload}.${changedSignature}`), null);
  });

  it('rejects malformed tokens and payloads with unexpected fields', () => {
    const signer = createTicketTokenSigner(TICKET_SECRET, { now: () => 1_750_000_000_000 });
    const malformedPayload = Buffer.from(
      JSON.stringify({ reference: 'ABCD2345', issuedAt: 1_750_000_000_000, email: 'private@example.test' }),
    ).toString('base64url');
    const malformedSignature = Buffer.from('not a signature').toString('base64url');

    for (const token of ['', 'a', 'a.b.c', '!.abc', `${malformedPayload}.${malformedSignature}`]) {
      assert.equal(signer.verify(token), null);
    }
    assert.throws(() => signer.sign('invalid'), /booking reference/);
    const previousTicketSecret = process.env.TICKET_SIGNING_SECRET;
    try {
      delete process.env.TICKET_SIGNING_SECRET;
      assert.throws(() => createTicketTokenSigner(undefined), /TICKET_SIGNING_SECRET/);
    } finally {
      if (previousTicketSecret === undefined) delete process.env.TICKET_SIGNING_SECRET;
      else process.env.TICKET_SIGNING_SECRET = previousTicketSecret;
    }
    assert.throws(() => createTicketTokenSigner('short'), /TICKET_SIGNING_SECRET/);
  });

  it('uses a ticket secret independent of the login-token secret', () => {
    const previousTicketSecret = process.env.TICKET_SIGNING_SECRET;
    const previousLoginSecret = process.env.AUTH_SECRET;
    try {
      process.env.TICKET_SIGNING_SECRET = TICKET_SECRET;
      process.env.AUTH_SECRET = LOGIN_SECRET;
      const ticketSigner = createTicketTokenSigner(undefined, { now: () => 1_750_000_000_000 });
      const ticket = ticketSigner.sign('ABCD2345');
      const loginToken = signToken({ sub: 'user-1', role: 'attendee' }, LOGIN_SECRET);

      assert.deepEqual(ticketSigner.verify(ticket), { reference: 'ABCD2345', issuedAt: 1_750_000_000_000 });
      assert.equal(verifyToken(loginToken, TICKET_SECRET), null);
      assert.equal(ticketSigner.verify(signToken({ reference: 'ABCD2345' }, LOGIN_SECRET)), null);
      assert.throws(
        () => createTicketTokenSigner(TICKET_SECRET, { authSecret: TICKET_SECRET }),
        /different from AUTH_SECRET/,
      );
      assert.throws(() => createTicketTokenSigner(LOGIN_SECRET), /different from AUTH_SECRET/);
    } finally {
      if (previousTicketSecret === undefined) delete process.env.TICKET_SIGNING_SECRET;
      else process.env.TICKET_SIGNING_SECRET = previousTicketSecret;
      if (previousLoginSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = previousLoginSecret;
    }
  });
});

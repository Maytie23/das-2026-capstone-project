import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTicketTokenSigner } from '../src/lib/ticketToken.js';
import { qrcode } from '../public/js/qr.js';
import { createTicketQr } from '../public/js/ticketQr.js';

const SECRET = 'stage-three-ticket-signing-secret';

function createSvgDocument() {
  return {
    createElementNS(namespace, tag) {
      return {
        namespace,
        tag,
        attributes: {},
        children: [],
        textContent: '',
        setAttribute(name, value) { this.attributes[name] = String(value); },
        append(...children) { this.children.push(...children); },
      };
    },
  };
}

describe('ticket QR generation', () => {
  it('encodes representative ticket strings as valid-sized QR module grids', () => {
    const matrices = [];
    for (const payload of [
      'HELLO WORLD',
      'eyJyZWZlcmVuY2UiOiJBRkJDMjM0NSIsImlzc3VlZEF0IjoxNzUwMDAwMDAwMDAwfQ.signature',
    ]) {
      const code = qrcode(0, 'M');
      code.addData(payload);
      code.make();

      const count = code.getModuleCount();
      assert.ok(count >= 21);
      assert.equal((count - 17) % 4, 0);
      assert.equal(code.isDark(0, 0), true);
      assert.equal(code.isDark(1, 1), false);
      assert.equal(code.isDark(1, 2), false);
      assert.equal(code.isDark(6, 0), true);
      matrices.push(Array.from({ length: count }, (_, row) =>
        Array.from({ length: count }, (_, col) => Number(code.isDark(row, col))).join(''),
      ).join(''));
    }
    assert.notEqual(matrices[0], matrices[1]);
  });

  it('creates a QR image from the signed token without exposing token text or PII', () => {
    const signer = createTicketTokenSigner(SECRET, { now: () => 1_750_000_000_000 });
    const token = signer.sign('ABCD2345');
    const document = createSvgDocument();
    const image = createTicketQr(token, { document, encoder: qrcode });

    assert.equal(image.tag, 'svg');
    assert.equal(image.attributes.role, 'img');
    assert.equal(image.attributes['aria-label'], 'Signed ticket QR code');
    assert.equal(image.children.length, 2);
    assert.equal(image.children[1].tag, 'path');
    assert.match(image.children[1].attributes.d, /^M/);
    assert.doesNotMatch(JSON.stringify(image), /ABCD2345|1750000000000|@/);
    assert.deepEqual(signer.verify(token), {
      reference: 'ABCD2345',
      issuedAt: 1_750_000_000_000,
    });
  });

  it('rejects missing and malformed ticket-token strings without attempting to encode them', () => {
    const encoder = () => {
      throw new Error('encoder must not be called for malformed ticket responses');
    };
    for (const token of ['', 'not-a-token', 'a.b.c', 'a'.repeat(2049)]) {
      assert.throws(
        () => createTicketQr(token, { document: createSvgDocument(), encoder }),
        /ticket token is invalid/i,
      );
    }
  });
});

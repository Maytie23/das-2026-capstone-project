import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/http/app.js';
import { Router } from '../src/http/router.js';

const EXPECTED_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

function assertSecurityHeaders(response, { allowScalarInlineStyles = false } = {}) {
  for (const [name, value] of Object.entries(EXPECTED_HEADERS)) {
    assert.equal(response.headers.get(name), value);
  }
  const policy = response.headers.get('content-security-policy');
  assert.ok(policy);
  assert.match(policy, /default-src 'self'/);
  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(policy, /script-src[^;]*unsafe-inline|unsafe-eval/);
  if (allowScalarInlineStyles) {
    assert.match(policy, /script-src[^;]*https:\/\/cdn\.jsdelivr\.net/);
    assert.match(policy, /style-src[^;]*'unsafe-inline'/);
    assert.match(policy, /font-src[^;]*https:\/\/fonts\.scalar\.com/);
  } else {
    assert.doesNotMatch(policy, /script-src[^;]*https:\/\/cdn\.jsdelivr\.net/);
    assert.doesNotMatch(policy, /style-src[^;]*unsafe-inline/);
    assert.doesNotMatch(policy, /style-src[^;]*https:\/\/cdn\.jsdelivr\.net/);
    assert.doesNotMatch(policy, /fonts\.scalar\.com/);
  }
}

describe('security headers and CSP', () => {
  const router = new Router();
  router.get('/test-error', () => {
    throw new Error('test failure');
  });
  const server = createAppServer({ router });
  let baseUrl;

  before(async () => {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it('sets headers on successful, error, and static-file responses', async () => {
    for (const path of [
      '/health',
      '/api/missing',
      '/test-error',
      '/missing-file.js',
      '/css/styles.css',
      '/js/qr.js',
      '/js/ticketQr.js',
      '/checkin',
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      if (path === '/test-error') assert.equal(response.status, 500);
      assertSecurityHeaders(response);
    }
    const docs = await fetch(`${baseUrl}/docs`);
    assertSecurityHeaders(docs, { allowScalarInlineStyles: true });
  });

  it('keeps every public page on external scripts compatible with the restrictive policy', async () => {
    for (const path of ['/', '/event', '/login', '/signup', '/organizer', '/tickets', '/checkin', '/docs']) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.equal(response.status, 200, path);
      assertSecurityHeaders(response, { allowScalarInlineStyles: path === '/docs' });
      const html = await response.text();
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
      for (const [, attributes, body] of scripts) {
        assert.match(attributes, /\bsrc\s*=/i, `${path} must not contain inline scripts`);
        assert.equal(body.trim(), '', `${path} must not contain inline script content`);
      }
    }
  });

  it('serves the documentation initializer externally while retaining Scalar', async () => {
    const docsResponse = await fetch(`${baseUrl}/docs`);
    const html = await docsResponse.text();
    assert.match(html, /https:\/\/cdn\.jsdelivr\.net\/npm\/@scalar\/api-reference@1\.72\.4\/dist\/browser\/standalone\.js/);
    assert.match(html, /src="\/js\/pages\/docs\.js"/);

    const initializer = await fetch(`${baseUrl}/js/pages/docs.js`);
    assert.equal(initializer.status, 200);
    assertSecurityHeaders(initializer);
    assert.match(await initializer.text(), /window\.Scalar\.createApiReference/);
  });

  it('serves an accessible staff check-in form without inline scripts', async () => {
    const response = await fetch(`${baseUrl}/checkin`);
    const html = await response.text();
    assert.match(html, /<form[^>]+method="post"[^>]+action="\/checkin"/);
    assert.match(html, /<label for="checkin-event-id">Event ID<\/label>/);
    assert.match(html, /<label for="checkin-token">Ticket token<\/label>/);
    assert.match(html, /role="status" aria-live="polite"/);
    assert.match(html, /keyboard-wedge scanner/i);
    assert.match(html, /Camera scanning is not supported/);
    assert.match(html, /src="\/js\/pages\/checkin\.js"/);
  });
});

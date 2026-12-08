import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openApiDocument } from '../src/http/openapi.js';
import { Router } from '../src/http/router.js';
import { registerApiRoutes } from '../src/http/routes.js';

describe('OpenAPI document', () => {
  const router = registerApiRoutes(new Router(), { eventService: {}, bookingService: {}, authService: {}, authSecret: 'test-secret-test-secret' });
  router.get('/health', () => {});

  const operations = Object.entries(openApiDocument.paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({ method: method.toUpperCase(), path })),
  );

  it('documents only routes that exist', () => {
    for (const { method, path } of operations) {
      const concrete = path.replace(/\{[^}]+\}/g, 'example');
      assert.ok(router.match(method, concrete), `${method} ${path} is documented but has no route`);
    }
  });

  it('documents every API route', () => {
    const expected = [
      'GET /health',
      'POST /api/auth/signup',
      'POST /api/auth/login',
      'GET /api/auth/me',
      'GET /api/my/events',
      'GET /api/my/reservations',
      'GET /api/bookings',
      'POST /api/events',
      'GET /api/events',
      'GET /api/events/{id}',
      'POST /api/events/{id}/tiers',
      'POST /api/events/{id}/publish',
      'POST /api/events/{id}/unpublish',
      'POST /api/bookings',
      'GET /api/bookings/{reference}',
      'GET /api/bookings/{reference}/cancellation-preview',
      'POST /api/bookings/{reference}/pay',
      'POST /api/bookings/{reference}/cancel',
      'POST /api/tiers/{tierId}/waitlist',
      'GET /api/waitlist',
      'DELETE /api/waitlist/{entryId}',
      'POST /api/offers/{offerId}/accept',
      'POST /api/offers/{offerId}/decline',
    ];
    assert.deepEqual(operations.map(({ method, path }) => `${method} ${path}`).sort(), expected.sort());
  });

  it('points every $ref at a defined component', () => {
    const refs = JSON.stringify(openApiDocument).match(/#\/components\/[a-z]+\/\w+/gi) ?? [];
    for (const target of refs) {
      const [, , group, name] = target.split('/');
      assert.ok(openApiDocument.components[group]?.[name], `${target} is not defined`);
    }
  });

  it('documents expected refund confirmation and the changed-amount response', () => {
    const cancellation = openApiDocument.paths['/api/bookings/{reference}/cancel'].post;
    const requestSchema = cancellation.requestBody.content['application/json'].schema;
    assert.equal(cancellation.requestBody.required, false);
    assert.equal(requestSchema.properties.expectedRefundAmountCents.minimum, 0);
    assert.ok(cancellation.responses[409].description.includes('REFUND_AMOUNT_CHANGED'));
    assert.ok(openApiDocument.components.schemas.Error.properties.error.properties.refundAmountCents);
    assert.match(cancellation.description, /retry.*reuses that persisted amount/i);
  });
});

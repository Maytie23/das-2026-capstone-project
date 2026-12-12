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
      'POST /api/events/{id}/staff/{staffId}',
      'DELETE /api/events/{id}/staff/{staffId}',
      'POST /api/bookings',
      'GET /api/bookings/{reference}',
      'GET /api/bookings/{reference}/ticket-token',
      'GET /api/bookings/{reference}/cancellation-preview',
      'POST /api/bookings/{reference}/pay',
      'POST /api/bookings/{reference}/cancel',
      'POST /api/tiers/{tierId}/waitlist',
      'GET /api/waitlist',
      'DELETE /api/waitlist/{entryId}',
      'POST /api/offers/{offerId}/accept',
      'POST /api/offers/{offerId}/decline',
      'POST /api/checkin',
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

  it('documents only public signup roles and the event-scoped staff operations', () => {
    assert.deepEqual(
      openApiDocument.components.schemas.NewAccount.properties.role.enum,
      ['attendee', 'organizer'],
    );
    const assignment = openApiDocument.paths['/api/events/{id}/staff/{staffId}'];
    assert.match(assignment.post.description, /only the event organizer/i);
    assert.match(assignment.post.description, /role alone does not grant event access/i);
    assert.ok(assignment.post.responses[409].description.includes('ALREADY_ASSIGNED'));
    assert.ok(assignment.delete);
  });

  it('documents login rate limiting and its Retry-After header', () => {
    const limited = openApiDocument.paths['/api/auth/login'].post.responses[429];
    assert.match(limited.description, /Retry-After/);
    assert.equal(limited.headers['Retry-After'].schema.minimum, 1);
    assert.match(limited.content['application/json'].schema.$ref, /Error$/);
  });

  it('documents the paid-booking ticket-token response without personal fields', () => {
    const operation = openApiDocument.paths['/api/bookings/{reference}/ticket-token'].get;
    const response = operation.responses[200].content['application/json'].schema;
    assert.deepEqual(response.required, ['token']);
    assert.deepEqual(Object.keys(response.properties), ['token']);
    assert.match(operation.description, /only.*paid booking/i);
    assert.match(operation.description, /not proof of admission/i);
  });

  it('documents staff check-in input, duplicate timestamps, and rate limiting', () => {
    const operation = openApiDocument.paths['/api/checkin'].post;
    const request = openApiDocument.components.schemas.CheckInRequest;
    assert.deepEqual(request.required, ['eventId', 'token']);
    assert.equal(request.additionalProperties, false);
    assert.ok(operation.security);
    assert.match(operation.description, /explicit assignment/i);
    assert.match(operation.description, /30 per client IP/i);
    assert.ok(operation.responses[429].headers['Retry-After']);
    assert.ok(operation.responses[409].description.includes('ALREADY_CHECKED_IN'));
    assert.ok(openApiDocument.components.schemas.Error.properties.error.properties.checkedInAt);
  });
});

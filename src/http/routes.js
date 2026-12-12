import { createGuards } from './guards.js';
import { openApiDocument } from './openapi.js';
import { DomainError } from '../domain/errors.js';
import { createCheckInRateLimiter, createLoginRateLimiter } from '../lib/rateLimit.js';

// Query strings are always text. Turn the number and flag fields into real
// types, and let the domain rules decide whether they are valid.
function toNumber(value) {
  if (value === undefined) return undefined;
  return value.trim() === '' ? Number.NaN : Number(value);
}

function toBoolean(value) {
  if (value === undefined) return undefined;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return value;
}

const EVENT_SEARCH_PARAMETERS = new Set([
  'q',
  'city',
  'from',
  'to',
  'maxPriceCents',
  'onlyAvailable',
  'sort',
  'limit',
  'offset',
]);

function searchCriteria(query) {
  for (const parameter of Object.keys(query)) {
    if (!EVENT_SEARCH_PARAMETERS.has(parameter)) {
      throw new DomainError('VALIDATION', `Unsupported event query parameter: ${parameter}`);
    }
  }

  return {
    q: query.q,
    city: query.city,
    from: query.from,
    to: query.to,
    maxPriceCents: toNumber(query.maxPriceCents),
    onlyAvailable: toBoolean(query.onlyAvailable),
  };
}

export function registerApiRoutes(
  router,
  {
    eventService,
    bookingService,
    checkInService,
    waitlistService,
    authService,
    authSecret,
    now,
    repository,
    trustedProxyIps = [],
  },
) {
  const {
    optionalUser,
    requireUser,
    requireRole,
    requireCurrentRole,
    requireAssignedStaffForEvent,
  } = createGuards({ authSecret, now, repository });
  const loginRateLimiter = createLoginRateLimiter({ now, trustedProxyIps });
  const checkInRateLimiter = createCheckInRateLimiter({ now, trustedProxyIps });

  router.get('/openapi.json', () => ({ status: 200, body: openApiDocument }));

  // --- Accounts: anyone can reach these two ---
  router.post('/api/auth/signup', async ({ body }) => ({ status: 201, body: await authService.signup(body) }));
  router.post('/api/auth/login', async ({ request, body }) => {
    const attempt = loginRateLimiter.consume(request);
    if (!attempt.allowed) {
      throw new DomainError('RATE_LIMITED', 'Too many login attempts. Try again later.', {
        retryAfterSeconds: attempt.retryAfterSeconds,
      });
    }
    return { status: 200, body: await authService.login(body) };
  });
  router.get('/api/auth/me', async ({ request }) => ({
    status: 200,
    body: await authService.me(requireUser(request).id),
  }));

  // --- Events: organizers write, everyone reads ---
  router.post('/api/events', async ({ request, body }) => ({
    status: 201,
    body: await eventService.createEvent((await requireRole(request, 'organizer')).id, body),
  }));

  router.get('/api/events', async ({ query }) => ({
    status: 200,
    body: await eventService.searchPublishedEventsPage(searchCriteria(query), query.sort ?? 'date', {
      limit: toNumber(query.limit),
      offset: toNumber(query.offset),
    }),
  }));

  // The organizer's own events, drafts included.
  router.get('/api/my/events', async ({ request }) => ({
    status: 200,
    body: { events: await eventService.listOwnEvents((await requireRole(request, 'organizer')).id) },
  }));
  router.get('/api/my/reservations', async ({ request }) => ({
    status: 200,
    body: { bookings: await bookingService.listOrganizerReservations((await requireRole(request, 'organizer')).id) },
  }));

  router.get('/api/events/:id', async ({ request, params }) => {
    const user = await optionalUser(request);
    return {
      status: 200,
      body: await eventService.getEvent(user?.role === 'organizer' ? user.id : undefined, params.id),
    };
  });

  router.post('/api/events/:id/tiers', async ({ request, params, body }) => ({
    status: 201,
    body: await eventService.addTier((await requireRole(request, 'organizer')).id, params.id, body),
  }));

  router.post('/api/events/:id/publish', async ({ request, params }) => ({
    status: 200,
    body: await eventService.publishEvent((await requireRole(request, 'organizer')).id, params.id),
  }));

  router.post('/api/events/:id/unpublish', async ({ request, params }) => ({
    status: 200,
    body: await eventService.unpublishEvent((await requireRole(request, 'organizer')).id, params.id),
  }));
  router.post('/api/events/:id/staff/:staffId', async ({ request, params }) => ({
    status: 201,
    body: await eventService.assignStaff(
      (await requireCurrentRole(request, 'organizer')).id,
      params.id,
      params.staffId,
    ),
  }));
  router.delete('/api/events/:id/staff/:staffId', async ({ request, params }) => ({
    status: 200,
    body: await eventService.removeStaffAssignment(
      (await requireCurrentRole(request, 'organizer')).id,
      params.id,
      params.staffId,
    ),
  }));

  // --- Bookings: attendees only, and only their own ---
  router.post('/api/bookings', async ({ request, body }) => ({
    status: 201,
    body: await bookingService.book((await requireRole(request, 'attendee')).id, body),
  }));

  router.get('/api/bookings', async ({ request }) => ({
    status: 200,
    body: { bookings: await bookingService.listMine((await requireRole(request, 'attendee')).id) },
  }));

  router.get('/api/bookings/:reference', async ({ request, params }) => ({
    status: 200,
    body: await bookingService.getBooking((await requireRole(request, 'attendee')).id, params.reference),
  }));
  router.get('/api/bookings/:reference/ticket-token', async ({ request, params }) => ({
    status: 200,
    body: await bookingService.getTicketToken((await requireRole(request, 'attendee')).id, params.reference),
    headers: { 'cache-control': 'no-store' },
  }));
  router.get('/api/bookings/:reference/cancellation-preview', async ({ request, params }) => ({
    status: 200,
    body: await bookingService.previewCancellation((await requireRole(request, 'attendee')).id, params.reference),
  }));

  router.post('/api/bookings/:reference/pay', async ({ request, params, body }) => ({
    status: 200,
    body: await bookingService.pay((await requireRole(request, 'attendee')).id, params.reference, body),
  }));

  router.post('/api/bookings/:reference/cancel', async ({ request, params, body }) => ({
    status: 200,
    body: await bookingService.cancel((await requireRole(request, 'attendee')).id, params.reference, body),
  }));

  router.post('/api/tiers/:tierId/waitlist', async ({ request, params, body }) => ({
    status: 201,
    body: await waitlistService.join((await requireRole(request, 'attendee')).id, params.tierId, body),
  }));
  router.delete('/api/waitlist/:entryId', async ({ request, params }) => ({
    status: 200,
    body: await waitlistService.leave((await requireRole(request, 'attendee')).id, params.entryId),
  }));
  router.get('/api/waitlist', async ({ request }) => ({
    status: 200,
    body: await waitlistService.listMine((await requireRole(request, 'attendee')).id),
  }));
  router.post('/api/offers/:offerId/accept', async ({ request, params }) => ({
    status: 200,
    body: await waitlistService.accept((await requireRole(request, 'attendee')).id, params.offerId),
  }));
  router.post('/api/offers/:offerId/decline', async ({ request, params }) => ({
    status: 200,
    body: await waitlistService.decline((await requireRole(request, 'attendee')).id, params.offerId),
  }));

  router.post('/api/checkin', async ({ request, body }) => {
    const attempt = checkInRateLimiter.consume(request);
    if (!attempt.allowed) {
      throw new DomainError('RATE_LIMITED', 'Too many check-in attempts. Try again later.', {
        retryAfterSeconds: attempt.retryAfterSeconds,
      });
    }

    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new DomainError('VALIDATION', 'Request body must be an object with eventId and token');
    }
    if (Object.keys(body).some((key) => key !== 'eventId' && key !== 'token')) {
      throw new DomainError('VALIDATION', 'Only eventId and token are accepted');
    }
    if (typeof body.eventId !== 'string' || body.eventId.trim() === '') {
      throw new DomainError('VALIDATION', 'eventId is required');
    }

    const eventId = body.eventId.trim();
    await requireAssignedStaffForEvent(request, eventId);
    return {
      status: 200,
      body: await checkInService.checkIn(eventId, body.token),
    };
  });

  return router;
}

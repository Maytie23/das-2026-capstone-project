const json = (schema) => ({ content: { 'application/json': { schema } } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

const errorResponse = (description, codes) => ({
  description: `${description} Possible codes: ${codes.map((code) => `\`${code}\``).join(', ')}.`,
  ...json(ref('Error')),
});

// Calls that need a logged-in user. Log in at POST /api/auth/login, then send the token as a bearer token.
const asUser = [{ BearerAuth: [] }];
const anyone = [];
const eventIdParam = { name: 'id', in: 'path', required: true, description: 'Event id', schema: { type: 'string' } };
const referenceParam = {
  name: 'reference',
  in: 'path',
  required: true,
  description: 'Booking reference, for example `A4WMMBBT`',
  schema: { type: 'string' },
};

const errors = {
  validation: errorResponse('The input is missing or wrong.', ['VALIDATION', 'INVALID_JSON']),
  unauthenticated: errorResponse('No token, or the token is edited or expired.', ['UNAUTHENTICATED']),
  forbidden: errorResponse('Your role is not allowed to do this, or the thing is not yours.', ['FORBIDDEN']),
  notFound: errorResponse('It does not exist (or is a draft you cannot see).', ['NOT_FOUND']),
};

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Event Ticketing API',
    version: '0.9.0',
    description: [
      'The Build 4 API: create events and ticket tiers, publish them, search, book, pay with a mock card and cancel.',
      '',
      'Since Build 5, data is stored in **SQLite** (`data/ticketing.db`) and survives a restart. When many people book the last seats at the same moment, exactly enough of them succeed and the rest get `SOLD_OUT`.',
      '',
      '**Who you are.** Public signup creates attendees or organizers; staff accounts are provisioned by an operator. Send the signed token as `Authorization: Bearer <token>`. Staff access is limited to events they have been assigned to.',
      '',
      '**Money** is always a whole number of the smallest unit (kobo or cents): `500000` is 5,000.00.',
      '',
      '**Errors** always have the same shape: `{ "error": { "code": "SOLD_OUT", "message": "..." } }`.',
    ].join('\n'),
  },
  servers: [{ url: '/', description: 'This server' }],
  tags: [
    { name: 'Accounts', description: 'Sign up, log in and say who you are.' },
    { name: 'Events', description: 'Organizers create and publish events. Anyone can search published ones.' },
    { name: 'Bookings', description: 'Attendees book, pay and cancel. Only the person who made a booking can see or change it.' },
    { name: 'Check-in', description: 'Assigned staff validate a signed ticket and record admission.' },
    { name: 'System' },
  ],
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Health check',
        operationId: 'health',
        security: anyone,
        responses: { 200: { description: 'The server is up.', ...json({ type: 'object', properties: { status: { const: 'ok' } } }) } },
      },
    },
    '/api/auth/signup': {
      post: {
        tags: ['Accounts'],
        summary: 'Sign up',
        description: 'Creates an account and returns a token. The password is stored only as a hash. (S01)',
        operationId: 'signup',
        security: anyone,
        requestBody: { required: true, ...json(ref('NewAccount')) },
        responses: {
          201: { description: 'The new user and a signed token.', ...json(ref('AuthResult')) },
          400: errors.validation,
          409: errorResponse('That email is already registered.', ['EMAIL_TAKEN']),
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Accounts'],
        summary: 'Log in',
        description: 'A wrong password and an unknown email give the same error, so the form cannot be used to find out who has an account. (S01)',
        operationId: 'login',
        security: anyone,
        requestBody: { required: true, ...json(ref('Credentials')) },
        responses: {
          200: { description: 'The user and a signed token.', ...json(ref('AuthResult')) },
          401: errorResponse('Wrong email or password.', ['INVALID_CREDENTIALS']),
          429: {
            description: 'The login attempt limit was reached. Wait for the number of seconds in the Retry-After header.',
            headers: {
              'Retry-After': {
                description: 'Seconds until another login attempt is allowed.',
                schema: { type: 'integer', minimum: 1 },
              },
            },
            ...json(ref('Error')),
          },
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Accounts'],
        summary: 'Who am I',
        operationId: 'me',
        security: asUser,
        responses: { 200: { description: 'The logged-in user.', ...json(ref('User')) }, 401: errors.unauthenticated },
      },
    },
    '/api/my/events': {
      get: {
        tags: ['Events'],
        summary: 'My events',
        description: 'The organizer\'s own events, drafts included.',
        operationId: 'listMyEvents',
        security: asUser,
        responses: {
          200: { description: 'Your events.', ...json({ type: 'object', properties: { events: { type: 'array', items: ref('EventDetail') } } }) },
          401: errors.unauthenticated,
          403: errors.forbidden,
        },
      },
    },
    '/api/my/reservations': {
      get: {
        tags: ['Bookings'],
        summary: 'Reservations for my events',
        description: 'Returns bookings associated only with events owned by the authenticated organizer. Attendee identity and internal payment fields are not included.',
        operationId: 'listMyReservations',
        security: asUser,
        responses: {
          200: { description: 'Bookings for your events, newest first.', ...json({ type: 'object', properties: { bookings: { type: 'array', items: ref('BookingWithEvent') } } }) },
          401: errors.unauthenticated,
          403: errors.forbidden,
        },
      },
    },
    '/api/events': {
      post: {
        tags: ['Events'],
        summary: 'Create an event',
        description: 'Creates a **draft** event owned by the caller. Drafts are not on the public list. (S02)',
        operationId: 'createEvent',
        security: asUser,
        requestBody: { required: true, ...json(ref('NewEvent')) },
        responses: {
          201: { description: 'The new draft event.', ...json(ref('EventDetail')) },
          400: errors.validation,
          401: errors.unauthenticated,
        },
      },
      get: {
        tags: ['Events'],
        summary: 'Search published events',
        description: 'Search, filter and sort **published** events. Every parameter is optional. (S05)',
        operationId: 'searchEvents',
        security: anyone,
        parameters: [
          { name: 'q', in: 'query', description: 'Text in the title or venue, ignoring case.', schema: { type: 'string' } },
          { name: 'city', in: 'query', description: 'Exact city, ignoring case.', schema: { type: 'string' }, example: 'lagos' },
          { name: 'from', in: 'query', description: 'Earliest start, inclusive.', schema: { type: 'string', format: 'date' } },
          {
            name: 'to',
            in: 'query',
            description: 'Latest start, inclusive. A date-only value includes the whole day.',
            schema: { type: 'string', format: 'date' },
          },
          {
            name: 'maxPriceCents',
            in: 'query',
            description: 'Cheapest tier must cost at most this. Events with no tiers are left out.',
            schema: { type: 'integer', minimum: 0 },
          },
          { name: 'onlyAvailable', in: 'query', description: 'Only events with seats left.', schema: { type: 'boolean' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['date', 'price', 'availability'], default: 'date' } },
          { name: 'limit', in: 'query', description: 'How many events to return. At most 100.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          { name: 'offset', in: 'query', description: 'How many matches to skip, for the next page.', schema: { type: 'integer', minimum: 0, default: 0 } },
        ],
        responses: {
          200: {
            description: 'Matching events. Ties are broken by title, then id.',
            ...json({
              type: 'object',
              properties: {
                events: { type: 'array', items: ref('EventSummary') },
                total: { type: 'integer', description: 'All matches, before paging.' },
                limit: { type: 'integer' },
                offset: { type: 'integer' },
              },
            }),
          },
          400: errors.validation,
        },
      },
    },
    '/api/events/{id}': {
      get: {
        tags: ['Events'],
        summary: 'View an event',
        description: 'A published event, or your own draft. Includes each tier with its seats left.',
        operationId: 'getEvent',
        // Anyone can view a published event; send your token to see your own draft.
        security: [{}, { BearerAuth: [] }],
        parameters: [eventIdParam],
        responses: { 200: { description: 'The event and its tiers.', ...json(ref('EventDetail')) }, 404: errors.notFound },
      },
    },
    '/api/events/{id}/tiers': {
      post: {
        tags: ['Events'],
        summary: 'Add a ticket tier',
        description: 'Only the organizer of the event can add tiers. (S03)',
        operationId: 'addTier',
        security: asUser,
        parameters: [eventIdParam],
        requestBody: { required: true, ...json(ref('NewTier')) },
        responses: {
          201: { description: 'The new tier, with 0 sold.', ...json(ref('Tier')) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/events/{id}/publish': {
      post: {
        tags: ['Events'],
        summary: 'Publish an event',
        description: 'Puts the event on the public list. It needs at least one tier. (S04)',
        operationId: 'publishEvent',
        security: asUser,
        parameters: [eventIdParam],
        responses: {
          200: { description: 'The published event.', ...json(ref('EventDetail')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The event has no tiers.', ['INVALID_STATE']),
        },
      },
    },
    '/api/events/{id}/unpublish': {
      post: {
        tags: ['Events'],
        summary: 'Unpublish an event',
        description: 'Takes the event off the public list and makes it a draft again. (S04)',
        operationId: 'unpublishEvent',
        security: asUser,
        parameters: [eventIdParam],
        responses: {
          200: { description: 'The event, now a draft.', ...json(ref('EventDetail')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/events/{id}/staff/{staffId}': {
      post: {
        tags: ['Events'],
        summary: 'Assign staff to an event',
        description: 'Only the event organizer can assign an existing staff account to their event. Staff role alone does not grant event access.',
        operationId: 'assignStaffToEvent',
        security: asUser,
        parameters: [
          eventIdParam,
          { name: 'staffId', in: 'path', required: true, description: 'Id of an existing provisioned staff account', schema: { type: 'string' } },
        ],
        responses: {
          201: { description: 'Staff assignment created.', ...json(ref('StaffAssignment')) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The staff account is already assigned to this event.', ['ALREADY_ASSIGNED']),
        },
      },
      delete: {
        tags: ['Events'],
        summary: 'Remove a staff assignment',
        description: 'Only the event organizer can remove an assignment from their event.',
        operationId: 'removeStaffFromEvent',
        security: asUser,
        parameters: [
          eventIdParam,
          { name: 'staffId', in: 'path', required: true, description: 'Id of the assigned staff account', schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Staff assignment removed.', ...json(ref('StaffAssignment')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/bookings': {
      get: {
        tags: ['Bookings'],
        summary: 'My bookings',
        description: 'Only the caller\'s own bookings, newest first, with the event and tier name. (S13)',
        operationId: 'listMyBookings',
        security: asUser,
        responses: {
          200: { description: 'Your bookings.', ...json({ type: 'object', properties: { bookings: { type: 'array', items: ref('BookingWithEvent') } } }) },
          401: errors.unauthenticated,
          403: errors.forbidden,
        },
      },
      post: {
        tags: ['Bookings'],
        summary: 'Book tickets',
        description: 'Holds seats in a tier of a published event. The booking starts as `pending`. (S06)',
        operationId: 'book',
        security: asUser,
        requestBody: { required: true, ...json(ref('NewBooking')) },
        responses: {
          201: { description: 'The pending booking.', ...json(ref('Booking')) },
          400: errors.validation,
          401: errors.unauthenticated,
          404: errors.notFound,
          409: errorResponse('Not enough seats left, or the event is not published.', ['SOLD_OUT', 'INVALID_STATE']),
        },
      },
    },
    '/api/bookings/{reference}': {
      get: {
        tags: ['Bookings'],
        summary: 'View a booking',
        operationId: 'getBooking',
        security: asUser,
        parameters: [referenceParam],
        responses: {
          200: { description: 'The booking.', ...json(ref('Booking')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
        },
      },
    },
    '/api/bookings/{reference}/ticket-token': {
      get: {
        tags: ['Bookings'],
        summary: 'Get a signed ticket token',
        description: 'Returns a signed token only to the attendee who owns a paid booking. The token contains only the booking reference and issued-at timestamp. It is not proof of admission; a check-in service must verify it and the current booking state.',
        operationId: 'getTicketToken',
        security: asUser,
        parameters: [referenceParam],
        responses: {
          200: {
            description: 'The signed ticket token for QR encoding.',
            headers: {
              'Cache-Control': {
                description: 'Prevents caching of signed ticket material.',
                schema: { type: 'string', const: 'no-store' },
              },
            },
            ...json({
              type: 'object',
              required: ['token'],
              properties: { token: { type: 'string' } },
            }),
          },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The booking is not paid and cannot receive a ticket token.', ['INVALID_STATE']),
        },
      },
    },
    '/api/bookings/{reference}/cancellation-preview': {
      get: {
        tags: ['Bookings'],
        summary: 'Preview booking cancellation',
        description: 'Returns the server-calculated cancellation refund amount without changing the booking, inventory, or gateway state. A first cancellation attempt uses the server current time and refund policy. If a refund amount was already prepared during an earlier attempt, the preview returns that persisted amount so retries preserve idempotency.',
        operationId: 'previewCancellation',
        security: asUser,
        parameters: [referenceParam],
        responses: {
          200: { description: 'Current cancellation preview.', ...json(ref('CancellationPreview')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The booking cannot be cancelled, has expired, or its event has started.', ['BOOKING_EXPIRED', 'EVENT_STARTED', 'INVALID_TRANSITION']),
        },
      },
    },
    '/api/bookings/{reference}/pay': {
      post: {
        tags: ['Bookings'],
        summary: 'Pay for a booking (mock)',
        description: [
          'Pays a `pending` booking with a mock payment token. No card number is ever sent. (S07)',
          '',
          '- `tok_success` pays.',
          '- `tok_declined` is declined: you get `402 PAYMENT_DECLINED`, the booking stays pending, and you can try again.',
          '',
          'While a payment attempt is still in progress, another pay or cancel request is refused with `409 INVALID_TRANSITION`; retry payment to reconcile the same attempt. A definitive decline clears the in-progress marker so another payment attempt can start.',
          'If the gateway accepts or processes a payment but the response is lost or throws, the booking retains its internal in-progress marker and inventory reservation. Retries reuse the same persisted attempt ID and booking-reference idempotency key.',
          'An unresolved attempt is not automatically cleared because that could mask a gateway success. Production payment providers need durable idempotency plus reconciliation or an operational recovery process.',
          'Paying a paid or cancelled booking is refused with `INVALID_TRANSITION`, and the card is never charged twice.',
          'An unpaid pending booking expires exactly 15 minutes after `createdAt`. Expired payments return `409 BOOKING_EXPIRED`; unresolved payment attempts are not expired while their in-progress marker is retained.',
        ].join('\n'),
        operationId: 'pay',
        security: asUser,
        parameters: [referenceParam],
        requestBody: {
          required: true,
          ...json({
            type: 'object',
            required: ['paymentToken'],
            properties: { paymentToken: { type: 'string', enum: ['tok_success', 'tok_declined'] } },
          }),
        },
        responses: {
          200: { description: 'The booking, now paid.', ...json(ref('Booking')) },
          400: errors.validation,
          401: errors.unauthenticated,
          402: errorResponse('The mock card was declined.', ['PAYMENT_DECLINED']),
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The booking is already paid or cancelled, a payment attempt is still in progress, or the booking hold expired.', ['INVALID_TRANSITION', 'BOOKING_EXPIRED']),
        },
      },
    },
    '/api/bookings/{reference}/cancel': {
      post: {
        tags: ['Bookings'],
        summary: 'Cancel a booking',
        description: [
          'Cancels a pending booking and releases its seats, or cancels a paid booking with a mock refund based on time until the event.',
          'A positive refund ends in `refunded`; a zero refund ends in `cancelled`. Paid cancellations include `refundAmountCents` and `refundedAt`.',
          'A first attempt calculates the amount using the server current time and policy. Optionally submit the amount shown by the preview as `expectedRefundAmountCents`; it is used only to detect a stale preview and is never the refund source of truth. If it differs from the authoritative amount, the server returns `409 REFUND_AMOUNT_CHANGED` with the new amount and does not proceed with that request.',
          'A retry after a refund amount was prepared reuses that persisted amount, even if the policy boundary has since passed. The prepared amount alone does not prove gateway success.',
          'Only the attendee who owns the booking can cancel it. A refund gateway failure leaves the booking and inventory unchanged; a new refund retry is allowed only before the event starts.',
          'If gateway success was recorded but local cancellation failed, a retry completes the local transition without another refund, even after the event starts.',
        ].join('\n'),
        operationId: 'cancel',
        security: asUser,
        parameters: [referenceParam],
        requestBody: {
          required: false,
          ...json({
            type: 'object',
            properties: {
              expectedRefundAmountCents: {
                type: 'integer',
                minimum: 0,
                description: 'The amount the attendee last reviewed. Used only to require renewed confirmation if the authoritative amount has changed.',
                example: 250000,
              },
            },
          }),
        },
        responses: {
          200: { description: 'The cancelled or refunded booking.', ...json(ref('Booking')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The booking cannot be cancelled, has expired, its event has started, or the refund amount changed since it was previewed. REFUND_AMOUNT_CHANGED includes the new server-calculated amount.', ['BOOKING_EXPIRED', 'EVENT_STARTED', 'INVALID_TRANSITION', 'REFUND_AMOUNT_CHANGED']),
          502: errorResponse('The mock refund could not be completed; retry only before the event starts.', ['REFUND_FAILED']),
        },
      },
    },
    '/api/tiers/{tierId}/waitlist': {
      post: {
        tags: ['Bookings'],
        summary: 'Join a sold-out tier waitlist',
        description: 'Adds the authenticated attendee to the tier FIFO waitlist only after all seats have been sold. Active offers reserve seats but do not count as sold. Quantity must be 1–10.',
        operationId: 'joinWaitlist',
        security: asUser,
        parameters: [{ name: 'tierId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, ...json({ type: 'object', required: ['quantity'], properties: { quantity: { type: 'integer', minimum: 1, maximum: 10 } } }) },
        responses: {
          201: { description: 'The waitlist entry.', ...json({ type: 'object', properties: { id: { type: 'string' }, tierId: { type: 'string' }, quantity: { type: 'integer' }, status: { type: 'string' }, position: { type: 'integer' }, createdAt: { type: 'string', format: 'date-time' } } }) },
          400: errors.validation,
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('Not all seats have been sold or the attendee already joined.', ['NOT_SOLD_OUT', 'ALREADY_ON_WAITLIST']),
        },
      },
    },
    '/api/waitlist': {
      get: {
        tags: ['Bookings'],
        summary: 'View my waitlist entries and offers',
        operationId: 'listWaitlist',
        security: asUser,
        responses: {
          200: { description: 'The attendee waitlist entries and offers.', ...json({ type: 'object', properties: { entries: { type: 'array', items: { type: 'object' } }, offers: { type: 'array', items: { type: 'object' } } } }) },
          401: errors.unauthenticated,
          403: errors.forbidden,
        },
      },
    },
    '/api/waitlist/{entryId}': {
      delete: {
        tags: ['Bookings'],
        summary: 'Leave an unoffered waitlist entry',
        operationId: 'leaveWaitlist',
        security: asUser,
        parameters: [{ name: 'entryId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'The waitlist entry marked left.', ...json({ type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['left'] } } }) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The entry has an active offer or is no longer active.', ['INVALID_TRANSITION']),
        },
      },
    },
    '/api/offers/{offerId}/accept': {
      post: {
        tags: ['Bookings'],
        summary: 'Accept a timed waitlist offer',
        description: 'Atomically creates a normal pending booking and transfers the offered seat reservation without charging the gateway.',
        operationId: 'acceptWaitlistOffer',
        security: asUser,
        parameters: [{ name: 'offerId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'The normal pending booking created from the offer.', ...json(ref('Booking')) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The offer is expired or no longer valid.', ['OFFER_EXPIRED', 'INVALID_TRANSITION']),
        },
      },
    },
    '/api/offers/{offerId}/decline': {
      post: {
        tags: ['Bookings'],
        summary: 'Decline a timed waitlist offer',
        operationId: 'declineWaitlistOffer',
        security: asUser,
        parameters: [{ name: 'offerId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'The declined offer; reserved seats were released.', ...json({ type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['declined'] } } }) },
          401: errors.unauthenticated,
          403: errors.forbidden,
          404: errors.notFound,
          409: errorResponse('The offer expired before it was declined.', ['OFFER_EXPIRED']),
        },
      },
    },
    '/api/checkin': {
      post: {
        tags: ['Check-in'],
        summary: 'Check in a signed ticket',
        description: [
          'Requires the current account to have the staff role and an explicit assignment to the requested event.',
          'The signed token authenticates the booking reference; the separate eventId only selects the event being checked in and must match the booking.',
          'Only paid, not-yet-checked-in bookings are eligible. Invalid or wrong-event codes return INVALID. A duplicate scan returns ALREADY_CHECKED_IN and the original checkedInAt timestamp.',
          'Check-in attempts are limited to 30 per client IP in a rolling minute; 429 responses include Retry-After.',
        ].join('\n'),
        operationId: 'checkIn',
        security: asUser,
        requestBody: { required: true, ...json(ref('CheckInRequest')) },
        responses: {
          200: { description: 'The booking was checked in.', ...json(ref('CheckInResult')) },
          400: errorResponse('The request is invalid or the signed ticket is malformed, forged, or for another event.', ['VALIDATION', 'INVALID']),
          401: errors.unauthenticated,
          403: errors.forbidden,
          409: errorResponse('The booking is not eligible or has already been checked in; duplicate responses include the original checkedInAt timestamp.', ['INVALID_STATE', 'ALREADY_CHECKED_IN']),
          429: {
            description: 'The check-in attempt limit was reached. Wait for the number of seconds in the Retry-After header.',
            headers: {
              'Retry-After': {
                description: 'Seconds until another check-in attempt is allowed.',
                schema: { type: 'integer', minimum: 1 },
              },
            },
            ...json(ref('Error')),
          },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'The token from signup or login.',
      },
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'SOLD_OUT' },
              message: { type: 'string', example: 'Only 1 ticket(s) left in General' },
              refundAmountCents: {
                type: 'integer',
                minimum: 0,
                description: 'Present only for REFUND_AMOUNT_CHANGED; the current server-calculated or persisted prepared amount.',
              },
              checkedInAt: {
                type: 'string',
                format: 'date-time',
                description: 'Present only for ALREADY_CHECKED_IN; the timestamp of the original successful check-in.',
              },
            },
          },
        },
      },
      NewAccount: {
        type: 'object',
        required: ['name', 'email', 'password'],
        properties: {
          name: { type: 'string', example: 'Ada Obi' },
          email: { type: 'string', example: 'ada@example.com' },
          password: { type: 'string', minLength: 8, example: 'correct horse battery' },
          role: { type: 'string', enum: ['attendee', 'organizer'], default: 'attendee' },
        },
      },
      StaffAssignment: {
        type: 'object',
        required: ['eventId', 'staffUserId'],
        properties: {
          eventId: { type: 'string' },
          staffUserId: { type: 'string' },
        },
      },
      Credentials: {
        type: 'object',
        required: ['email', 'password'],
        properties: { email: { type: 'string' }, password: { type: 'string' } },
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string' },
          role: { type: 'string', enum: ['attendee', 'organizer', 'staff'] },
        },
      },
      AuthResult: {
        type: 'object',
        properties: { token: { type: 'string' }, user: ref('User') },
      },
      NewEvent: {
        type: 'object',
        required: ['title', 'city', 'startsAt'],
        properties: {
          title: { type: 'string', example: 'Lagos Tech Meetup' },
          city: { type: 'string', example: 'Lagos' },
          venue: { type: 'string', example: 'Landmark Centre' },
          startsAt: { type: 'string', format: 'date-time', example: '2026-12-05T17:00:00Z' },
        },
      },
      EventSummary: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          city: { type: 'string' },
          venue: { type: 'string' },
          startsAt: { type: 'string', format: 'date-time' },
          status: { type: 'string', enum: ['draft', 'published'] },
          tierCount: { type: 'integer' },
          minPriceCents: { type: ['integer', 'null'], description: 'Price of the cheapest tier, or null with no tiers.' },
          seatsLeft: { type: 'integer', description: 'Seats left across all tiers.' },
        },
      },
      EventDetail: {
        allOf: [
          ref('EventSummary'),
          {
            type: 'object',
            properties: { organizerId: { type: 'string' }, tiers: { type: 'array', items: ref('Tier') } },
          },
        ],
      },
      NewTier: {
        type: 'object',
        required: ['name', 'priceCents', 'capacity'],
        properties: {
          name: { type: 'string', example: 'General' },
          priceCents: { type: 'integer', minimum: 0, example: 500000 },
          capacity: { type: 'integer', minimum: 1, example: 100 },
        },
      },
      Tier: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          eventId: { type: 'string' },
          name: { type: 'string' },
          priceCents: { type: 'integer' },
          capacity: { type: 'integer' },
          sold: { type: 'integer' },
          seatsLeft: { type: 'integer' },
        },
      },
      NewBooking: {
        type: 'object',
        required: ['tierId', 'quantity'],
        properties: { tierId: { type: 'string' }, quantity: { type: 'integer', minimum: 1, maximum: 10, example: 2 } },
      },
      BookingWithEvent: {
        allOf: [
          ref('Booking'),
          {
            type: 'object',
            properties: {
              tierName: { type: 'string' },
              event: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  city: { type: 'string' },
                  venue: { type: 'string' },
                  startsAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        ],
      },
      Booking: {
        type: 'object',
        properties: {
          reference: { type: 'string', example: 'A4WMMBBT' },
          eventId: { type: 'string' },
          tierId: { type: 'string' },
          quantity: { type: 'integer' },
          amountCents: { type: 'integer', description: 'Tier price times quantity.' },
          status: { type: 'string', enum: ['pending', 'paid', 'cancelled', 'refunded', 'checked_in'] },
          createdAt: { type: 'string', format: 'date-time' },
          paidAt: { type: 'string', format: 'date-time' },
          cancelledAt: { type: 'string', format: 'date-time' },
          refundAmountCents: { type: 'integer', minimum: 0 },
          refundedAt: { type: 'string', format: 'date-time' },
        },
      },
      CheckInRequest: {
        type: 'object',
        required: ['eventId', 'token'],
        additionalProperties: false,
        properties: {
          eventId: { type: 'string', description: 'Event the staff member is checking in at.' },
          token: { type: 'string', description: 'The complete signed ticket token encoded in the QR code.' },
        },
      },
      CheckInResult: {
        type: 'object',
        required: ['reference', 'eventId', 'status', 'checkedInAt'],
        properties: {
          reference: { type: 'string' },
          eventId: { type: 'string' },
          status: { const: 'checked_in' },
          checkedInAt: { type: 'string', format: 'date-time' },
        },
      },
      CancellationPreview: {
        type: 'object',
        required: ['reference', 'status', 'refundAmountCents'],
        properties: {
          reference: { type: 'string' },
          status: { type: 'string', enum: ['pending', 'paid'] },
          refundAmountCents: { type: 'integer', minimum: 0, description: 'Calculated by the server using its current time and refund policy. Confirmation recalculates the final amount.' },
        },
      },
    },
  },
};

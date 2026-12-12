# Build 9: QR check-in, CI, security, demo-ready

*Week 12 of the course. Starts from the finished state of Build 8.*

**You deliver:** a signed QR code for every paid booking, staff check-in, rejection of forged and repeated scans, security headers and rate limiting, automated tests on every push, and a project ready to demo.

**You practise:** signing and verification, continuous integration, web security basics, handling secrets.

**Done when**
- The full path works in the browser: organizer publishes, attendee books, pays and sees a QR code, staff scans it, and a second scan is rejected.
- `npm test` passes, including forged-code, duplicate-scan and simultaneous-scan tests.
- A push to GitHub runs the tests automatically and they pass.
- You have one "the AI got this wrong" story ready for the demo.

## User stories in this build

### S14: As a staff, I want to scan a ticket's QR code at the door, so that I can admit the right people

- **Given** a paid booking
  **When** staff scan its QR code
  **Then** the booking is checked in and the time is recorded.
- **Given** a QR code for a different event
  **When** staff scan it at this event
  **Then** it is rejected.
- **Given** an attendee account
  **When** it tries to scan a ticket
  **Then** the request is rejected with `FORBIDDEN`.

### S15: As a staff, I want to have forged and repeated scans rejected, so that nobody gets in twice or with a fake

- **Given** a QR code that was edited or made up **Then** it is rejected as invalid.
- **Given** a valid code that has already been scanned **Then** it is rejected as a duplicate and shows when it was first used.
- **Given** a booking that was refunded or cancelled **Then** its code is rejected.
- **Given** two staff scan the same code at the same moment
  **When** both requests arrive together
  **Then** exactly one is admitted.

### S16: As a team, I want to run automated tests on every push, so that we notice breakage early

Build 9 adds the automated workflow. The criteria are in the second bullet below.

- **Given** the project
  **When** someone runs `npm test`
  **Then** every test runs and the command fails if any test fails. (Build 2)
- **Given** a push to GitHub
  **When** the workflow runs
  **Then** `npm test` runs automatically, and a failing test shows as a failed check. (Build 9)

### Stage 1: staff provisioning and event assignment

- Public signup creates only attendee and organizer accounts. Staff accounts
  are provisioned by an operator with `npm run staff:provision`.
- An organizer can assign an existing staff account only to an event they own,
  and can remove that assignment. Staff access is event-scoped; the staff role
  alone does not grant access.
- Every protected request verifies the signed token and checks the account's
  current database role. Deleting an account invalidates its tokens; changing
  its role immediately changes which operations it may use.
- The assignment API is `POST /api/events/{id}/staff/{staffId}` and
  `DELETE /api/events/{id}/staff/{staffId}`. The provisioning and local seed
  safety instructions are in `README.md`; request examples are in
  `docs/api-examples.md`.

### Stage 2: ticket signing, security headers and rate limiting

- Ticket signing uses HMAC-SHA256 with `TICKET_SIGNING_SECRET`, separate from
  `AUTH_SECRET`. Set a unique secret of at least 32 bytes; there is no fallback.
  Tokens contain only the booking reference and an issued-at Unix timestamp in
  milliseconds.
- All API, error and static-file responses include `X-Content-Type-Options`,
  `Referrer-Policy` and a restrictive Content Security Policy. The documentation
  page keeps its Scalar CDN dependency but initializes it from an external
  same-origin script. Since Scalar injects inline styles, only the `/docs`
  document policy permits inline styles and its font origin; inline scripts
  remain disallowed.
- Login is limited to five attempts per client IP in a rolling 15-minute window.
  The reusable check-in limiter is configured for 30 attempts per IP per minute;
  no check-in route is added in this stage. Rate-limit errors return `429` and
  `Retry-After`.
- Forwarded client IPs are ignored unless the direct peer is listed in
  `TRUSTED_PROXY_IPS` as an exact IP address. Invalid forwarded values fall back
  to the direct peer. See `.env.example` for the environment variables.

### Stage 3: attendee ticket QR display

- The attendee tickets page requests a signed token for each paid booking from
  `GET /api/bookings/{reference}/ticket-token`. The endpoint requires the owner
  of the booking and returns only `{ "token": "..." }`; pending, cancelled and
  refunded bookings do not receive a token. Token responses are not cached.
- The token is signed by the Stage 2 HMAC-SHA256 signer and contains only the
  booking reference and issued-at timestamp. The browser encodes that exact
  token with the vendored `public/js/qr.js` encoder and creates an accessible
  SVG locally. No attendee or event details are included in the QR payload.
- Configure a unique `TICKET_SIGNING_SECRET` of at least 32 bytes, distinct
  from `AUTH_SECRET`, before starting the server. `.env.example` lists the
  required variables; the server does not provide a ticket-secret fallback.
- The QR display is not proof of admission. Signature and booking-state
  validation at check-in belong to a later stage; this stage adds no check-in
  route or UI.
- `public/js/qr.js` vendors `qrcode-generator` v2.0.4 from upstream commit
  `83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8` under the MIT licence. The source
  and complete licence text are recorded in `docs/third-party-notices.md`.

### Stage 4: check-in backend

- `POST /api/checkin` accepts exactly `{ "eventId": "...", "token": "..." }`.
  The token is the complete signed ticket token issued for a paid booking; the
  server does not accept a separate booking reference.
- A request requires an authenticated account whose current role is `staff`
  and an explicit assignment to the requested event. The signed booking
  reference is verified and resolved server-side, and the booking must still
  be paid, not expired, cancelled, refunded, or previously checked in.
- A successful response records the first-use timestamp and returns the
  reference, event id, `checked_in` status and `checkedInAt`. A repeated scan
  returns `409 ALREADY_CHECKED_IN` with that original timestamp. Invalid,
  forged, modified and wrong-event tokens return `400 INVALID`; ineligible
  bookings return `409 INVALID_STATE`; unauthenticated, non-staff or
  unassigned callers receive the standard `401`/`403` errors.
- Attempts are limited to 30 per client IP in a rolling minute, before
  authentication, token verification or database work. The response is
  `429 RATE_LIMITED` with `Retry-After`. Forwarded client IP handling still
  requires explicit trusted-proxy configuration.
- SQLite stores `checked_in_at` using the existing additive migration approach.
  The status transition and first-use time are conditionally updated in one
  `BEGIN IMMEDIATE` transaction; the memory repository applies the same
  eligibility checks. Inventory is not changed by check-in.
- This stage adds the backend only. It does not add a scanner/check-in page,
  change the attendee QR display, or add/alter CI. See `docs/api-examples.md`
  for request and response examples.

### Stage 5: staff check-in frontend

- Staff use `public/checkin.html` at `/checkin`. The page verifies the current
  session and reveals the form only for a staff account; the API still
  authoritatively checks the current role and event assignment on every scan.
  Staff sign in with their provisioned account and must use an event ID for an
  event an organizer has assigned to them. There is no assigned-events listing
  endpoint, so the event ID is entered manually.
- The form sends exactly `{ "eventId": "...", "token": "..." }` to
  `POST /api/checkin` through the authenticated frontend API adapter. It shows
  the booking reference and first-use time only on a valid success response.
  It gives distinct feedback for duplicate, unassigned, ineligible,
  rate-limited, and invalid-or-wrong-event responses without showing raw server
  errors or attendee details.
- Keyboard-wedge scanner support is provided: focus the labeled ticket-token
  field, scan to type the decoded token as keyboard input, and let the scanner's
  Enter key submit the form. Staff can also paste a token and press the
  accessible submit button. The page prevents duplicate submissions while a
  request is pending and provides a clear-for-next-attendee action.
- Camera scanning is not supported. The attendee page displays the signed QR
  using the vendored encoder, but QR decoding has not been verified in a browser
  or with a physical scanner. Staff can use a keyboard-wedge scanner that types
  its decoded token into the check-in field, or enter a token manually. The page
  uses external JavaScript only and preserves the existing CSP. Keyboard
  navigation, visible labels, live status feedback and responsive actions are
  included.
- This stage does not change the check-in API/OpenAPI contract or add CI.
  Automated browser/device scanner validation is not part of this stage; see
  the Stage 5 test record in `docs/ai-log.md`.

## AI prompt

Give your AI tool these files first: README.md, docs/user-stories.md, docs/build-9.md and everything in src/, public/ and test/.

Then paste the prompt below. When it answers, do not trust it yet: read the code, run the checks in "Done when", and write what was wrong in `docs/ai-log.md`.

```text
We are building Build 9 of the Event Ticketing capstone, in plain JavaScript
(ES modules, Node 22.13 or newer, no outside packages). Read README.md,
docs/user-stories.md, docs/build-9.md and everything in src/, public/ and
test/ before you write anything.

1. src/lib/ticketToken.js: sign and verify a ticket token with HMAC-SHA256 from
   node:crypto and compare in constant time. The payload holds only the
   booking reference and an issued-at time, never a name or an email. Use a
   different secret from the login tokens, from an environment variable, with
   no default value in production code.

2. A QR code for every paid booking on tickets.html. The encoder is the
   vendored public/js/qr.js; treat it as a black box and only call it.

3. src/services/checkinService.js, POST /api/checkin and public/checkin.html
   (paste or scan a code), for staff only.
   - A code that was edited or made up is INVALID.
   - A booking that is cancelled or refunded is rejected.
   - A code already used is rejected as a duplicate and shows when it was
     first used.
   - Two staff scanning the same code at the same moment: exactly one is
     admitted. Do it in a single atomic UPDATE, not a read then a write.

4. src/http/securityHeaders.js (Content-Security-Policy with no inline
   scripts, X-Content-Type-Options, Referrer-Policy) and src/lib/rateLimit.js
   (limit login and check-in attempts per IP).

5. .github/workflows/ci.yml: on every push and pull request, set up Node 22,
   run npm test.

6. docs/security-checklist.md, a short checklist of what we protect and how,
   and a .env.example with the secrets the app needs (no real values).

7. Tests: a forged token, a duplicate scan, a cancelled booking's code, a
   wrong role, and two simultaneous scans.

Rules: no secret in Git; no personal data in the QR code. When you are done,
list every file you changed and any rule from this prompt that you were
unsure about.
```

## Definition of done

The Definition of done in [user-stories.md](user-stories.md) applies to every story in this build.

[All milestones](milestones.md) · [Build 8](build-8.md)

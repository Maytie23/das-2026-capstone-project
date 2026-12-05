# AI log

Every time you give an AI tool a significant prompt, add an entry. Three lines each.
"Nothing was wrong" is allowed, but it is rarely true. Your instructor will read this.

## Build 1

### Prompt 1: Implement and verify the domain core
- **What I asked:** Work only on Build 1, inspect the repository and Build 1 documentation, implement or preserve event/tier, booking, inventory, FIFO waitlist, and reference lookup behavior, then run the demo and benchmark.
- **What came back:** The repository already contained a complete Build 1 implementation in `src/domain/inventory.js`, `ids.js`, `errors.js`, `validation.js`, and `waitlistQueue.js`, plus demo and benchmark scripts. I preserved those implementations and tightened edge cases: available seats are clamped to zero, organizer/user IDs are validated, cancellation verifies the tier has enough sold inventory to release, and `ids.js` exposes a `newReference()` alias for the documented API.
- **What was wrong (or "nothing"):** Nothing was missing from the acceptance flow, but `seatsLeft()` could return a negative number if inventory state was corrupted. I reviewed that cancellation could not otherwise create negative inventory, and added an invariant check for cancellation. I also made the demo explicitly print sold-out state. No Build 2-9 features were added.

## Build 2

### Prompt 1: Build 2 prompt (docs/build-2.md)
- **What I asked:** Implement Build 2 only: review the documented stories; complete event search, filtering, sorting with an in-house merge sort, publish/unpublish domain behavior, automated coverage, and verify Build 1.
- **What came back:** The branch already contained `eventSearch.js`, `sorting.js`, event summaries and the test runner. I retained those modules, hardened filtering for malformed criteria and missing summary fields, added domain `unpublishEvent`, wrote the three S04 acceptance criteria based on the existing publish/list behavior, and expanded tests for edge cases and comparator-descending order.
- **What was correct or incomplete:** The merge sort was already stable, returned a copy and had O(n log n) time complexity. Search/filter/sort supported the documented criteria, but malformed query types could throw native errors and impossible ISO dates could be normalized; optional fields also needed safe handling. The inventory domain had publish behavior but no corresponding unpublish function. My first targeted test run caught a missing test import; I added it and reran successfully.
- **What I reviewed or improved:** Added validation for filter object/keys/types and ISO calendar dates, excluded malformed event dates when date filtering, safely treated absent title/venue/city fields, and verified the source summaries remain unchanged. Added S04 domain coverage and Build 2 criteria in `docs/build-2.md`.
- **Verification:** `npm test` passed all 200 tests; targeted domain tests passed all 36; `npm run demo` and `npm run benchmark` completed. Node reported v22.19.0. The benchmark reported Array.find 302.77 ms and Map.get 0.37 ms for 500 lookups across 100,000 bookings.

## Build 3

### Prompt 1: Build 3 prompt (docs/build-3.md)
- **What I asked:** Add the architecture diagrams, booking state machine, Node HTTP router/server, configuration, startup script, and tests.
- **What came back:** A layered architecture document, explicit booking transitions, static-file HTTP server, `/health` route, startup configuration, and `node:test` coverage.
- **What was wrong (or "nothing"):** The first server draft relied on an implicit response/request property for HEAD handling and had redundant error-status logic; both were simplified. Added a regression test proving static requests cannot escape `public/`.

### Focused review and regression checks
- **What I reviewed:** Build 3 was already present on `build-3`: the architecture diagrams, pure booking state machine, HTTP router/server, configuration, and their tests. I preserved those working modules and did not add REST functionality.
- **What I corrected:** Malformed non-string state values could throw during interpolation instead of returning `INVALID_TRANSITION`; error messages now safely label non-string states.
- **HTTP method correction:** Existing routes return HTTP 405 for unsupported methods where applicable, with an `Allow` header. Unknown routes remain HTTP 404, and existing API unsupported-method behavior is unchanged.
- **Tests and verification:** Added state-machine coverage for malformed transition requests without booking mutation. Expanded actual HTTP tests for JSON content type, unsupported methods, CSS delivery, missing assets and private source-file denial. Final `npm test`: 211 passed, 0 failed across 44 suites; focused HTTP/router tests: 14 passed, 0 failed; `git diff --check` passed. Branch: `build-3`. No commit, push or merge was performed.

## Build 4

### Prompt 1: Build 4 prompt (docs/build-4.md)
- **What I asked:** The Build 4 prompt: an in-memory repository, event and booking services, a mock payment gateway, the API routes, `docs/api-examples.md` and API tests that start the real server.
- **What came back:** `src/repositories/memory.js`, `src/services/eventService.js`, `src/services/bookingService.js`, `src/lib/mockPaymentGateway.js`, `src/http/routes.js`, wiring in `src/server.js`, an error-code-to-status map in `src/http/app.js`, `docs/api-examples.md` and `test/api.test.js`.
- **What was wrong (or "nothing"):** In the Build 3 code, every DomainError came back as 400, so `SOLD_OUT` and `NOT_FOUND` would have had the wrong status; added one code-to-status map in `app.js`. The validation helpers lived privately inside `inventory.js`, so reusing them meant moving them to `src/domain/validation.js` rather than copying. Known gap left on purpose: two bookings at the same moment can both take the last seat (Build 5).
- **Rules I was unsure about:** whether `venue` is required (kept optional, as in Build 2); whether a stranger paying someone else's booking should get 403 or 404 (chose 403 `FORBIDDEN`); added `unpublish`, `GET /api/events/:id` and `GET /api/bookings/:reference`, which the prompt did not list but S04 and the curl examples need.

### Prompt 2: Build 4 completion review
- **What I asked:** Compare every Build 4 requirement against the existing API, tests and docs; fill only gaps; use existing bearer-token signup/login in curl examples; preserve SQLite and later-build functionality.
- **What was already implemented:** The async memory repository, injected services, event/tier management, publishing and unpublishing, paginated search, booking, mock payment, cancellation, consistent JSON errors, and API tests were already present. The API tests exercise both memory and SQLite repositories.
- **What was wrong or incomplete:** Search silently treated malformed `onlyAvailable` values as false, accepted empty numeric/sort parameters as if omitted, and ignored unsupported query parameters. The API walkthrough still used `x-user-id`, and its cancellation example reused the reference of the already-paid booking.
- **What I changed:** Search accepts boolean availability values (`true`/`false`, also `1`/`0`); invalid availability values including an empty value, empty numeric `maxPriceCents`/`limit`/`offset`, invalid or empty `sort`, and unsupported query parameters return `VALIDATION`. Added API tests for valid availability values, malformed/empty values, unsupported parameters, and inventory remaining unchanged after a duplicate cancellation. Updated the curl walkthrough to use signup/login bearer tokens and to copy a new pending booking reference before cancellation. I left the server's SQLite default and existing authentication implementation unchanged.
- **Verification:** Focused API tests passed 116/116 across the memory and SQLite repositories. Final `npm test` passed 223 tests across 44 suites (0 failed). `npm run demo` showed Ada booking 2 of 3, Bayo rejected with `SOLD_OUT`, the event sold out, two waitlist entries, cancellation returning seats, and Chidi first in line. `git diff --check` passed.

## Build 5

### Prompt 1: move to SQLite and reproduce the problem (docs/build-5.md)
- **What I asked:** `src/db/schema.sql` and `src/db/connection.js` on `node:sqlite`, a SQLite repository with the same methods as `memory.js`, `scripts/seed.js`, and `scripts/oversell-demo.js` firing 50 bookings at the last seat with `Promise.all`.
- **What came back:** The schema (users, events, ticket_tiers, bookings with PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK, including `CHECK (sold >= 0 AND sold <= capacity)`), `src/repositories/sqlite.js` with prepared `?` statements, the seed and oversell scripts, and `seed`/`oversell` in `package.json`.
- **What was wrong (or "nothing"):** The CHECK on `sold` did **not** catch the bug: every racing request saved `sold = 9 + 1 = 10`, so the column looked right while 50 bookings existed for 1 seat (a lost update). The demo had to count rows in `bookings`, not just read `sold`. SQLite also ignores FOREIGN KEY unless `PRAGMA foreign_keys = ON` is set on every connection. There is no signup yet, so bookings would fail their FOREIGN KEY on `users`; the repository inserts a bare user row the first time an id is seen (`INSERT OR IGNORE`).
- **Rules I was unsure about:** whether `users` should exist before Build 7 (kept it, with name, email and role empty for now).

### Prompt 2: fix it
- **What I asked:** Reserve seats with one atomic UPDATE and use the changed-row count; add `test/oversell.test.js`; show the demo before and after.
- **What came back:** `reserveSeats` and `releaseSeats` in both repositories, `bookingService.book` using `reserveSeats` instead of read-check-write, `cancel` using `releaseSeats`, and the oversell test. Demo before: 50 succeeded, 59 bookings for 10 seats. After: 1 succeeded, 49 `SOLD_OUT`, 10 bookings for 10 seats.
- **Why a lock variable or a second check does not work:** A second check reads the same stale number, because every request can read before any of them writes; checking twice only makes the gap smaller, not gone. A lock variable lives in one Node process, so a second server process (or a script writing to the same database) never sees it, and a forgotten unlock after an error blocks every later booking.
- **What was wrong (or "nothing"):** If saving the booking failed after the seat was taken, the seat stayed taken forever; added a `releaseSeats` in a `catch`. I checked that the test fails without the fix by putting the Build 4 lines back: all 4 oversell tests failed, then passed again with the fix. Known gap for Build 8: two cancel requests at the same moment could both pass the status check (refunds must release seats exactly once).

### Prompt 3: Build 5 completion review
- **What was already implemented:** SQLite persistence and server configuration, schema constraints, parameterized repository queries, restart persistence coverage, the conditional atomic seat update, and a `Promise.all` oversell demo/test were already present.
- **What was still wrong:** The seat update and booking insert were separate database operations. The compensation catch could restore inventory after an insert error, but it was not atomic and the insert path could leave a user row behind.
- **What I changed:** Added `reserveSeatsAndInsertBooking` to both repository implementations. SQLite now uses `BEGIN IMMEDIATE` to reserve capacity and insert the booking in one transaction; failed inserts roll back both the inventory change and any user row. The booking service uses this repository operation. The SQLite race test now sends 50 concurrent attempts through two independent connections to the same file and checks one success, 49 `SOLD_OUT`, bounded inventory, and exactly 10 bookings. A trigger-based failure test checks rollback; existing API booking/cancellation tests remain in place.
- **Verification:** Focused API, oversell, and SQLite tests passed 129/129. `npm test` passed 224/224. `npm run demo` passed. `npm run oversell` reproduced the Build 4 bug (50 successes and 59 bookings for 10 seats) and confirmed the fix (1 success, 49 `SOLD_OUT`, 10 bookings). `git diff --check` passed.
- **Known limitations:** Cancellation still releases inventory and updates booking status separately; the existing Build 8 note about concurrent cancellation remains. The original roadmap PDF was not available in the repository or project parent, so this review used `docs/build-5.md`, S08 acceptance criteria, README, and existing tests.

## Build 6

### Prompts 1–5: Vanilla frontend stages and final acceptance review
- **What I asked:** Implement and review the Build 6 vanilla frontend in stages: event discovery/filtering, event details and booking, checkout countdown and mock payment, payment failure handling, then final acceptance and verification. Preserve the existing backend, authentication, and separate `event-ui/` app.
- **What came back:** Discovery supports inclusive start/end date filtering, validation, price and availability filters, deterministic sorting, and navigation through the mock API abstraction. The existing event-details flow already met Stage 2 requirements. Checkout displays the booking amount in cents, counts down to the hold deadline, safely handles success/decline and retry, and disables payment after expiry. Mock payment rejects expired holds, invalid methods, and repeat payment attempts.
- **What was wrong or incomplete:** Review found the mock payment API could report an already-paid booking as successful and treated arbitrary payment tokens as card declines. The API now rejects repeat payment transitions and validates the two supported mock tokens; checkout also prevents duplicate submissions, handles expiry during a request, and cleans up its timer on state changes/page exit. Final browser review exposed overlapping discovery reloads appending duplicate results; rendering now ignores stale responses. No real payment, backend, authentication, refund, cancellation, or Build 7 functionality was added.
- **Verification:** Focused frontend/mock API, latest-request, and REST API tests passed 130/130; `npm test` passed 238/238; `npm run demo` completed successfully, including its expected `SOLD_OUT` booking attempt. Browser checks covered combined discovery filters, navigation, sold-out ticket controls, checkout totals, decline/retry, and expiry disabling payment. A regression test proves a slower stale response cannot overwrite the latest result. `git diff --check` passed.
- **Known limitations:** This is the mock frontend flow, not server-integrated payment processing. Expired holds disable payment but do not release inventory; inventory release on expiry belongs to a later milestone. The original capstone roadmap PDF was unavailable, so the review used checked-in Build 6, Build 2, Build 4, user-story, README, and test documentation.


# API walkthrough (Build 4)

Start the server first:

```bash
npm start          # listens on http://localhost:3000
```

The full reference, where you can also try each call, is at http://localhost:3000/docs.

Since Build 5 the server stores data in SQLite (`data/ticketing.db`), so it
survives a restart. The examples create their own accounts and event. Each
signup email can be registered only once; on later runs, use the login examples
to get fresh tokens. Ids and booking references are new for every event and
booking: copy them from each response into the variables below.

## Sign up and log in

Create these accounts once. Copy each returned `token` for the calls below.
The password is for this local demo only.

```bash
curl -s -X POST http://localhost:3000/api/auth/signup \
  -H 'content-type: application/json' \
  -d '{"name":"Build 4 Organizer","email":"build4-organizer@example.com","password":"organizer-demo-password","role":"organizer"}'

curl -s -X POST http://localhost:3000/api/auth/signup \
  -H 'content-type: application/json' \
  -d '{"name":"Build 4 Attendee","email":"build4-attendee@example.com","password":"attendee-demo-password","role":"attendee"}'
```

For later runs, log in instead and copy the returned token:

```bash
curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"build4-organizer@example.com","password":"organizer-demo-password"}'

curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"build4-attendee@example.com","password":"attendee-demo-password"}'
```

Set the tokens copied from the signup or login responses:

```bash
ORG_TOKEN=paste-organizer-token-here
ATTENDEE_TOKEN=paste-attendee-token-here
```

Calls that change events require the organizer token; booking and payment calls
require the attendee token. Public event searches do not require a token.
For protected requests, the API also checks the account's current database
role. A deleted account receives `401 UNAUTHENTICATED`; a role that no longer
permits the operation receives `403 FORBIDDEN`. A token's role claim alone does
not preserve access after account changes.

## Errors

Errors use this shape; `REFUND_AMOUNT_CHANGED` additionally returns the
authoritative `refundAmountCents` that the attendee must review:

```json
{ "error": { "code": "SOLD_OUT", "message": "Only 1 ticket(s) left in General" } }
```

| Code | Status | When |
|---|---|---|
| `VALIDATION`, `INVALID_JSON` | 400 | The input is missing or wrong |
| `UNAUTHENTICATED` | 401 | Missing, invalid or expired bearer token, or the account no longer exists |
| `PAYMENT_DECLINED` | 402 | The mock card was declined. The booking stays pending |
| `FORBIDDEN` | 403 | Not your event, booking or staff assignment |
| `NOT_FOUND` | 404 | No such event, tier, booking, staff account, assignment or route |
| `SOLD_OUT`, `INVALID_STATE`, `INVALID_TRANSITION` | 409 | The request clashes with the current state |
| `BOOKING_EXPIRED` | 409 | The unpaid booking's 15-minute hold elapsed |
| `EVENT_STARTED` | 409 | A new paid-booking refund cannot be initiated after its event starts |
| `REFUND_AMOUNT_CHANGED` | 409 | The refund amount changed since the preview; review the returned amount and confirm again |
| `REFUND_FAILED` | 502 | The mock refund failed; the paid booking and seats are unchanged. Retry before event start while mock state survives |
| `ALREADY_ASSIGNED` | 409 | The staff account is already assigned to this event |
| `RATE_LIMITED` | 429 | The login or check-in attempt limit was reached; retry after the number of seconds in the `Retry-After` header |

## 1. Create an event (organizer)

```bash
curl -s -X POST http://localhost:3000/api/events \
  -H 'content-type: application/json' -H "Authorization: Bearer $ORG_TOKEN" \
  -d '{"title":"Lagos Tech Meetup","city":"Lagos","venue":"Landmark Centre","startsAt":"2026-12-05T17:00:00Z"}'
```

`201` with the new draft event. Copy its id:

```bash
EVENT_ID=paste-the-id-here
```

## 2. Add a ticket tier (organizer)

`priceCents` is whole cents (or kobo): 500000 is 5,000.00.

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/tiers \
  -H 'content-type: application/json' -H "Authorization: Bearer $ORG_TOKEN" \
  -d '{"name":"General","priceCents":500000,"capacity":100}'
```

`201` with the tier, `sold: 0` and `seatsLeft: 100`. Copy its id:

```bash
TIER_ID=paste-the-id-here
```

## 3. Publish the event (organizer)

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/publish \
  -H "Authorization: Bearer $ORG_TOKEN"
```

`200` with `"status":"published"`. An event with no tiers gets `409 INVALID_STATE`.

To take it off the public list again:

```bash
curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/unpublish \
  -H "Authorization: Bearer $ORG_TOKEN"
```

(Publish it again before you carry on.)

## 4. Assign staff to an event (organizer)

Staff accounts are created by an operator with the provisioning instructions
in the README. Use the staff id printed by that command. Public signup cannot
create staff accounts.

```bash
STAFF_ID=paste-the-provisioned-staff-id-here

curl -s -X POST http://localhost:3000/api/events/$EVENT_ID/staff/$STAFF_ID \
  -H "Authorization: Bearer $ORG_TOKEN"
```

`201` returns the event id and staff user id. Only the organizer who owns the
event can assign staff, and the target account must already have the `staff`
role. Repeating an assignment returns `409 ALREADY_ASSIGNED`.

Remove the assignment:

```bash
curl -s -X DELETE http://localhost:3000/api/events/$EVENT_ID/staff/$STAFF_ID \
  -H "Authorization: Bearer $ORG_TOKEN"
```

`200` confirms removal. An organizer cannot assign or remove staff for another
organizer's event. Future staff-only event operations must verify both the
current staff account and this explicit event assignment.

## 5. Search published events (anyone)

All query parameters are optional: `q` (title or venue), `city`, `from`, `to`
(a date-only `to` includes the whole day), `maxPriceCents`, `onlyAvailable=true`,
and `sort` = `date` (default), `price` or `availability`.

```bash
curl -s 'http://localhost:3000/api/events?city=lagos&maxPriceCents=600000&sort=price'
```

`200` with `{"events":[...]}`. Drafts are never listed.

## 6. View one event (anyone)

```bash
curl -s http://localhost:3000/api/events/$EVENT_ID
```

`200` with the event and its tiers, including `seatsLeft` for each.

## 7. List your bookings (attendee)

The response contains only the signed-in attendee's bookings, with event and
ticket-tier display details.

```bash
curl -s http://localhost:3000/api/bookings \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

## 8. Book tickets (attendee)

```bash
curl -s -X POST http://localhost:3000/api/bookings \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":2}"
```

`201` with a `pending` booking, its `amountCents` and its `reference`. Copy the reference:

```bash
REF=paste-the-reference-here
```

## 9. View a booking (the attendee who made it)

```bash
curl -s http://localhost:3000/api/bookings/$REF \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

## 10. Pay for a booking (the attendee who made it)

The mock gateway never sees a card number. It takes a payment token instead:
`tok_success` pays, `tok_declined` is declined.

A declined card (`402 PAYMENT_DECLINED`, the booking stays pending):

```bash
curl -s -X POST http://localhost:3000/api/bookings/$REF/pay \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d '{"paymentToken":"tok_declined"}'
```

A valid card (`200`, `"status":"paid"`):

```bash
curl -s -X POST http://localhost:3000/api/bookings/$REF/pay \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d '{"paymentToken":"tok_success"}'
```

Paying again gets `409 INVALID_TRANSITION`, and the card is not charged a second time.
While a payment request is in progress, another payment or cancellation request
also gets `409 INVALID_TRANSITION`. Retrying payment reconciles the same persisted
attempt; a definitive decline clears the in-progress marker so another payment
attempt can be started. If the gateway accepts or processes a charge but a
response is lost or throws, the marker and inventory reservation remain; retries
reuse the same payment attempt ID and booking-reference idempotency key.
Automatically clearing an unresolved attempt would be unsafe because it could
mask gateway success. The mock gateway keeps idempotency records in process
memory, so it cannot guarantee recovery of an unresolved charge across an
application restart. A production provider must support durable idempotency and
a reconciliation or operational recovery process.

## 11. Cancel a booking (the attendee who made it)

Preview the amount first. The server calculates the first cancellation
attempt's amount using its current time and the refund policy. The attendee
submits this value as an expected amount so a changed preview cannot be
silently accepted; it does not determine the final refund.

Cancel a pending booking to release its seats without a refund. For a paid
booking, the mock gateway returns a refund based on time until the event:
100% at least 7 days before, 50% at least 2 days before, and 0% less than 2
days before. Exact boundaries receive the better tier. A started event cannot
begin a new cancellation or refund. Refunds use integer cents, and a positive refund produces
`"status":"refunded"`; a zero refund produces `"status":"cancelled"`.

```bash
curl -s http://localhost:3000/api/bookings/$REF/cancellation-preview \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"

REFUND_AMOUNT_CENTS=paste-the-refundAmountCents-value-here

curl -s -X POST http://localhost:3000/api/bookings/$REF/cancel \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d "{\"expectedRefundAmountCents\":$REFUND_AMOUNT_CENTS}"
```

The response includes `refundAmountCents` and `refundedAt` for paid bookings,
including zero-refund cancellations. Repeating a cancellation is rejected and
does not release seats again. A transient mock refund failure returns
`502 REFUND_FAILED`; the booking stays paid, the seats remain held, and retrying
is safe before the event starts while the mock gateway's in-memory state
survives because the booking reference is the refund idempotency key. If the
gateway already confirmed a refund but local cancellation failed, retry can
finalize the recorded success without another refund, even after the event
starts. A prepared amount alone is not proof of gateway success; a failed
refund is not initiated after the event starts. If local confirmation is
missing after the event starts, a read-only lookup must verify the exact
successful refund; a missing result, mismatch, or lookup error returns
`409 EVENT_STARTED` and leaves the booking and seats unchanged. The mock
gateway stores charge/refund records in process memory. If it succeeds but the
application loses its process before success is durably recorded in the
database, recovery after restart is not guaranteed. A production payment
provider must support durable idempotency and refund lookup.

### Preview the cancellation refund (the attendee who made it)

The preview uses the server's current time and refund policy for a first
attempt. If an amount was already prepared by an earlier attempt, it returns
that persisted amount so retry confirmation preserves idempotency. The preview
is read-only:
it does not cancel the booking, release seats, or contact the gateway. A pending
booking previews as zero. Confirmation still recalculates the final amount on
the server.

```bash
curl -s http://localhost:3000/api/bookings/$REF/cancellation-preview \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

`200` example for a paid booking:

```json
{
  "reference": "paste-the-reference-here",
  "status": "paid",
  "refundAmountCents": 250000
}
```

Only the booking owner can preview. The API returns `403 FORBIDDEN` for another
attendee. A paid booking whose event has started can show its already-prepared
amount; confirmation is allowed only if an earlier gateway success can be
verified, otherwise it returns `409 EVENT_STARTED`. An expired unpaid booking
returns `409 BOOKING_EXPIRED`.

If a first attempt crosses either refund-policy boundary after preview, the
server returns `409 REFUND_AMOUNT_CHANGED` and the new `refundAmountCents`
without proceeding with that request. The attendee must review and explicitly
confirm the changed amount. Retries after amount preparation reuse the stored
amount; preparation alone does not prove gateway success.

## 12. Join and manage a waitlist

Join with 1–10 tickets only after all seats have actually been sold. Seats reserved by active offers do not count as sold; if `sold < capacity`, the request returns `NOT_SOLD_OUT`.

```bash
curl -s -X POST http://localhost:3000/api/tiers/$TIER_ID/waitlist \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d '{"quantity":2}'
```

View your entries and active offers:

```bash
curl -s http://localhost:3000/api/waitlist \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

Leave an unoffered entry:

```bash
curl -s -X DELETE http://localhost:3000/api/waitlist/$ENTRY_ID \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

Accept or decline an active offer:

```bash
curl -s -X POST http://localhost:3000/api/offers/$OFFER_ID/accept \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"

curl -s -X POST http://localhost:3000/api/offers/$OFFER_ID/decline \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

Acceptance creates a normal pending booking; it does not charge the mock
gateway. The booking then uses the existing 15-minute payment hold.

## 13. View reservations for your events (organizer)

This endpoint returns bookings only for events owned by the authenticated
organizer. Attendees and unauthenticated callers cannot access it. The response
omits attendee identity and internal payment fields.

```bash
curl -s http://localhost:3000/api/my/reservations \
  -H "Authorization: Bearer $ORG_TOKEN"
```

`200` response shape (optional timestamps and refund fields are omitted here):

```json
{
  "bookings": [
    {
      "reference": "paste-the-reference-here",
      "eventId": "paste-the-event-id-here",
      "tierId": "paste-the-tier-id-here",
      "quantity": 2,
      "amountCents": 500000,
      "status": "paid",
      "createdAt": "2026-11-25T12:00:00.000Z",
      "paidAt": "2026-11-25T12:01:00.000Z",
      "event": {
        "title": "Lagos Tech Meetup",
        "city": "Lagos",
        "venue": "Landmark Centre",
        "startsAt": "2026-12-05T17:00:00.000Z"
      },
      "tierName": "General"
    }
  ]
}
```

An organizer with no bookings receives `200` and `"bookings":[]`. An
unauthenticated request returns `401 UNAUTHENTICATED`; a non-organizer receives
`403 FORBIDDEN`.

## 14. Check in a signed ticket (assigned staff)

Use the signed token returned by the paid-booking ticket-token endpoint. The
token itself authenticates the booking reference; do not send a separate
booking reference. The staff account must be assigned to the event in
`$EVENT_ID`.

```bash
curl -i -s -X POST http://localhost:3000/api/checkin \
  -H 'content-type: application/json' \
  -H "Authorization: Bearer $STAFF_TOKEN" \
  -d "{\"eventId\":\"$EVENT_ID\",\"token\":\"paste-signed-ticket-token-here\"}"
```

`200` records admission and returns:

```json
{
  "reference": "paste-the-reference-here",
  "eventId": "paste-the-event-id-here",
  "status": "checked_in",
  "checkedInAt": "2027-01-15T12:00:00.000Z"
}
```

A repeated scan returns `409` and preserves the original use time:

```json
{
  "error": {
    "code": "ALREADY_CHECKED_IN",
    "message": "This ticket has already been checked in",
    "checkedInAt": "2027-01-15T12:00:00.000Z"
  }
}
```

Malformed, forged, modified, or wrong-event tokens return `400 INVALID`.
Unpaid, pending, cancelled, refunded, expired, refund-completing, or otherwise
ineligible bookings return `409 INVALID_STATE`. Missing authentication returns
`401 UNAUTHENTICATED`; an account without the current `staff` role, or staff
without an explicit assignment to the requested event, receives `403 FORBIDDEN`.
The request is limited to 30 attempts per client IP in a rolling minute; a
`429 RATE_LIMITED` response includes `Retry-After`. Forwarded client IPs are
used only when the direct peer is explicitly configured as a trusted proxy.
Check-in does not release or otherwise change ticket inventory.

## Health check

```bash
curl -s http://localhost:3000/health
```

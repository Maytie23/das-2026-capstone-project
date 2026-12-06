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

## Errors

Every error has the same shape:

```json
{ "error": { "code": "SOLD_OUT", "message": "Only 1 ticket(s) left in General" } }
```

| Code | Status | When |
|---|---|---|
| `VALIDATION`, `INVALID_JSON` | 400 | The input is missing or wrong |
| `UNAUTHENTICATED` | 401 | Missing, invalid or expired bearer token |
| `PAYMENT_DECLINED` | 402 | The mock card was declined. The booking stays pending |
| `FORBIDDEN` | 403 | Not your event or not your booking |
| `NOT_FOUND` | 404 | No such event, tier, booking or route |
| `SOLD_OUT`, `INVALID_STATE`, `INVALID_TRANSITION` | 409 | The request clashes with the current state |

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

## 4. Search published events (anyone)

All query parameters are optional: `q` (title or venue), `city`, `from`, `to`
(a date-only `to` includes the whole day), `maxPriceCents`, `onlyAvailable=true`,
and `sort` = `date` (default), `price` or `availability`.

```bash
curl -s 'http://localhost:3000/api/events?city=lagos&maxPriceCents=600000&sort=price'
```

`200` with `{"events":[...]}`. Drafts are never listed.

## 5. View one event (anyone)

```bash
curl -s http://localhost:3000/api/events/$EVENT_ID
```

`200` with the event and its tiers, including `seatsLeft` for each.

## 6. List your bookings (attendee)

The response contains only the signed-in attendee's bookings, with event and
ticket-tier display details.

```bash
curl -s http://localhost:3000/api/bookings \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

## 7. Book tickets (attendee)

```bash
curl -s -X POST http://localhost:3000/api/bookings \
  -H 'content-type: application/json' -H "Authorization: Bearer $ATTENDEE_TOKEN" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":2}"
```

`201` with a `pending` booking, its `amountCents` and its `reference`. Copy the reference:

```bash
REF=paste-the-reference-here
```

## 8. View a booking (the attendee who made it)

```bash
curl -s http://localhost:3000/api/bookings/$REF \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

## 9. Pay for a booking (the attendee who made it)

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

## 10. Cancel an unpaid booking (the attendee who made it)

Make a second booking as in step 6 and copy its new reference into `REF` before
running the cancellation call. Its seats go back to the tier.

```bash
curl -s -X POST http://localhost:3000/api/bookings/$REF/cancel \
  -H "Authorization: Bearer $ATTENDEE_TOKEN"
```

`200` with `"status":"cancelled"`. A paid booking gets `409 INVALID_STATE`:
cancelling paid bookings means refunds, which arrive in Build 8.

## Health check

```bash
curl -s http://localhost:3000/health
```

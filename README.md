# Event Ticketing and Booking: Course Capstone

**Organizers publish events. Attendees buy tickets. Staff check people in with QR codes.**

You will build a full-stack ticketing platform over nine weekly Build sessions, using an AI coding tool as your partner. The app looks simple on the surface. It hides three hard problems, and solving them well is what this project is about.

## The three hard problems

1. **Overselling.** One ticket is left and fifty people press Buy at the same moment. Exactly one of them must get it.
2. **Refunds.** When someone cancels, how much money goes back depends on how close the event is, and the seats must be released exactly once.
3. **Waitlists.** When an event is sold out and a seat frees up, the person who has waited longest is offered it, for a limited time, and then it passes to the next person.

## What you will build

| Role | What they can do |
|---|---|
| **Organizer** | Create, edit and publish events and ticket tiers. See bookings for their own events only. |
| **Attendee** | Browse and search events, book tickets, pay (mock payment), cancel and get a refund, join waitlists, see their own tickets. |
| **Staff** | Scan tickets at the door for events they are assigned to. Nothing else. Staff accounts are provisioned by an operator, not public signup. |

The finished project has a website (HTML, CSS, JavaScript), a JavaScript API, and a database. Payments are simulated: no real money moves.

## How the course works

Every Build session has four steps:

1. **Gap lesson.** Your instructor teaches the things you have not been taught yet but need for this build.
2. **Prompt and build.** You give your AI tool a clear description of the milestone and the rules, and let it write a first draft.
3. **Review.** You read the code, run it, and decide what is wrong. You fix it, and you tell the AI why it was wrong.
4. **Ship.** You commit on a branch named `build-N`, open a pull request into `main`, and merge it.

**The AI writing the code is not the skill being graded.** The skill is knowing what to ask for, and knowing whether what came back is correct.

### The AI log

Keep a file called `docs/ai-log.md`. For every important prompt, write:

- what you asked,
- what came back,
- what was wrong with it (or "nothing"), and what you changed.

You will add at least one entry in every build. It counts toward your grade.

## The nine Build classes

The capstone is built in nine Build classes, one milestone each. Every class follows the same four steps: a short gap lesson, prompt and build, review, ship. The full list of what each class delivers and when it is done is in [docs/milestones.md](docs/milestones.md).

| Build | Class | You deliver | New ideas taught first |
| --- | --- | --- | --- |
| 1 | Domain core in the terminal | Events, ticket tiers, bookings with a capacity rule, a first-in-first-out waitlist, fast lookup by reference | Running Node, modules, `Map`, classes, errors, money as whole cents, Big O |
| 2 | Search, sorting and the first tests | Search, filter and sort events with your own merge sort, the backlog as user stories, the first automated tests | `node:test`, pure functions, comparators, stability, user stories and acceptance criteria |
| 3 | Architecture, state machine and server skeleton | A layered design, the booking life cycle as a state machine, a web server with `/health` and static files | HTTP requests and responses, status codes, routers, state machines, diagrams |
| 4 | A working REST API (in memory) | Create, publish, search, book, pay (mock) and cancel through an API | `async`/`await`, dependency injection, repositories, REST design |
| 5 | SQLite and the overselling fix | Data in SQLite, and the last-ticket problem reproduced and then fixed | SQL, atomic updates, constraints, parameterised queries, concurrency |
| 6 | Frontend on mock data | Browse, filter, view an event, choose tickets, check out with a countdown, mock card payment | The DOM, forms, ES modules in the browser, accessibility basics |
| 7 | Login, roles and a connected app | Signup and login, three roles, private data, the website talking to the real API | `fetch`, password hashing, tokens, authentication versus authorization |
| 8 | Refunds, waitlist, expiry and a real test suite | A refund policy, cancelling, waitlist offers with a time limit, unpaid bookings that expire, a debugging exercise | A controllable clock in tests, boundary cases, testing concurrency, debugging method, scheduled jobs |
| 9 | QR check-in, CI and security | Signed QR tickets, staff check-in, forged and repeated scans rejected, security headers, rate limiting, tests on every push, a demo-ready project | Signing versus encrypting, GitHub Actions, security headers, secrets |

The three hard problems arrive where you would expect: overselling in Build 5, and refunds and waitlists in Build 8.

For every Build class, work on a branch named `build-N` (for example `build-2`), open a pull request into `main`, and merge it.

## Stack

- **Frontend:** HTML, CSS, JavaScript (no framework)
- **Backend:** Node.js 22.13 or newer, JavaScript API
- **Database:** SQLite
- **Tests:** Node's built-in test runner
- No outside packages are needed. Check your Node version with `node --version`.

## Build 1: run it

Build 1 is the domain core: the rules of booking, running in the terminal. There is no website, API or database yet. Those arrive in later builds.

### 1. Check Node

```bash
node --version      # must print v22.13.0 or higher
```

If it is lower, install the current LTS from https://nodejs.org and open a new terminal.

### 2. Get the code

```bash
git clone https://github.com/dejibimbolaAyo/das-2026-capstone-project.git
cd das-2026-capstone-project
```

There is nothing to `npm install`. The project uses no outside packages.

### 3. Run the demo

``bash
npm run demo
``

You should see Ada book 2 of 3 seats, Bayo refused for asking for 2 when only 1 is left (`SOLD_OUT`), the event sell out, two people join the waitlist, a booking found by its reference, and Ada's cancellation freeing seats so the waitlist shows who is next. The reference code and ids change on every run. That is expected.

### 4. Run the benchmark

```bash
npm run benchmark
```

It looks up 500 bookings among 100,000, once with `Array.find` and once with `Map.get`. The exact times depend on your computer, but the Map should be hundreds of times faster. Open `scripts/benchmark-lookup.js`, double `BOOKINGS`, and run it again. Which number grows, and which stays flat?

### 5. Read the code

Read in this order:

1. `src/domain/errors.js`: one error type with a code, such as `SOLD_OUT`.
2. `src/domain/ids.js`: ids and booking references.
3. `src/domain/inventory.js`: tiers, seats left, and the booking rules.
4. `src/domain/waitlistQueue.js`: a first-in-first-out queue built from a linked list.
5. `scripts/demo.js`: how the pieces are used together.

### If something goes wrong

| You see | Do this |
|---|---|
| `command not found: node` | Install Node (step 1). |
| `SyntaxError: Cannot use import statement` or an unknown-option error | Your Node is too old. Upgrade to 22.13 or higher. |
| `Cannot find module` | You are in the wrong folder. Run `pwd` and `cd` into the project root, where `package.json` is. |

### Your Build 1 task

Follow the "Done when" list in [docs/build-1.md](docs/build-1.md). Work on a branch called `build-1`, add your first entry to `docs/ai-log.md`, and open a pull request into `main`.

## Documents

- [docs/milestones.md](docs/milestones.md): the nine Builds at a glance, with a glossary.
- [docs/build-1.md](docs/build-1.md) to [docs/build-9.md](docs/build-9.md): one file per Build, with its deliverables and its user stories with acceptance criteria.
- [docs/user-stories.md](docs/user-stories.md): the product backlog and the definition of done.

## Rules of the road

- Work on a branch called `build-N`, open a pull request, merge to `main`. Do not push straight to `main`.
- Never commit secrets, passwords or `.env` files.
- Money is stored as whole numbers of the smallest unit (kobo or cents), never as decimals.
- You are responsible for every line of your project, including the lines the AI wrote.

## Project layout

```
src/domain/        plain rules: no I/O, no HTTP
src/services/      business rules for the API, using domain rules and a repository
src/db/           SQLite schema (constraints) and the connection
src/repositories/  data access only: SQLite for the server, in memory for comparison
src/lib/           outside services, such as the mock payment gateway
src/http/          router, routes and the HTTP server: translation only
scripts/           things you run by hand
docs/              milestones, user stories and API examples
```

## Build 4: try the API

```bash
npm start
```

Open http://localhost:3000/docs for the API docs. Every route, its inputs and its errors are listed there, and you can send test requests from the page. The page is built from the OpenAPI document in `src/http/openapi.js`, served at `/openapi.json`, so change that file whenever you change a route.

To use Hoppscotch, import `docs/hoppscotch/build-4.collection.json` (Collections, then Import, then Hoppscotch) and `docs/hoppscotch/local.environment.json` (Environments, then Import), select the environment, and run the folders in order. Each request saves the ids that the next one needs. You can also import `docs/openapi.json` into Hoppscotch, Postman or Insomnia; regenerate it with `npm run export:openapi`.

For a walkthrough in the terminal, follow [docs/api-examples.md](docs/api-examples.md): every call, with `curl`, in the order create, publish, book, pay.

## Build 5: SQLite and the last ticket

```bash
ALLOW_DEMO_SEED=true npm run seed  # local demo data only; blocked when NODE_ENV=production
npm start          # the API now keeps its data after a restart
npm run oversell   # 50 people try to book the last seat at the same moment
```

In PowerShell, opt in only for local demo data and then clear the flag:

```powershell
$env:ALLOW_DEMO_SEED = 'true'
npm run seed
Remove-Item Env:ALLOW_DEMO_SEED
```

`npm run oversell` runs the race twice. The Build 4 way (read the tier, check in JavaScript, then save) lets all 50 bookings through. The Build 5 way takes the seats with one atomic statement, `UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity`, and only the request that changed a row gets the seat: 1 succeeds, 49 get `SOLD_OUT`. `test/oversell.test.js` proves it, and fails if the fix is removed.

The server's database lives in `data/ticketing.db` (set `DATABASE_PATH` to use another file). Delete the `data/` folder to start again. The schema, with its PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK constraints, is in `src/db/schema.sql`.

## Build 9 Stage 1: provision and assign staff

Public signup accepts attendees and organizers only. An operator provisions each
staff account against the configured `DATABASE_PATH` with
`npm run staff:provision`; set `STAFF_NAME`, `STAFF_EMAIL`, and `STAFF_PASSWORD`
in the process environment. The password is never accepted as a command-line
argument or printed. Do not put credentials in scripts or tracked files.

On PowerShell, enter the password with hidden input and clear the environment
variables after provisioning:

```powershell
$env:STAFF_NAME = Read-Host "Staff name"
$env:STAFF_EMAIL = Read-Host "Staff email"
$securePassword = Read-Host "Staff password" -AsSecureString
$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
  $env:STAFF_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
  npm run staff:provision
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  Remove-Item Env:STAFF_NAME -ErrorAction SilentlyContinue
  Remove-Item Env:STAFF_EMAIL -ErrorAction SilentlyContinue
  Remove-Item Env:STAFF_PASSWORD -ErrorAction SilentlyContinue
}
```

The command reports the provisioned staff id, which an organizer can assign to
one of their events through `POST /api/events/{id}/staff/{staffId}`. Only that
event's owner can assign or remove the relationship. A staff role alone grants
no event access; future event staff operations must verify the assignment.

`npm run seed` contains fixed local demo credentials for organizer and attendee
accounts. It requires the explicit `ALLOW_DEMO_SEED=true` opt-in and refuses to
run when `NODE_ENV=production`; it does not create a staff account. Never use
the demo seed for production data. A database seeded before this safeguard may
still contain the former `staff@demo.test` account and its public password.
Do not reuse an old demo database outside local development; use a fresh
production database and provision unique staff credentials.

## Build 9 Stage 3: attendee ticket QR codes

The attendee My Tickets page requests a signed token for each paid booking and
renders it as a QR code in the browser. The token contains only the booking
reference and issued-at timestamp; the token endpoint is owner-protected and
returns a `Cache-Control: no-store` response. QR codes do not prove admission:
the check-in verification flow is a later Build 9 stage.

Set `TICKET_SIGNING_SECRET` to a unique secret of at least 32 bytes, different
from `AUTH_SECRET`, before starting the server. Do not commit `.env` or use a
real secret in source, tests, or docs. The QR encoder is vendored at
`public/js/qr.js`; its verified source and MIT licence are in
`docs/third-party-notices.md`.

For local development in PowerShell, generate distinct secrets in the process
environment:

```powershell
$env:AUTH_SECRET = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64'))"
$env:TICKET_SIGNING_SECRET = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64'))"
npm start
```

Clear these values after stopping the server. For production, use the hosting
platform's secret manager instead of shell history or a checked-in file.

## Build 9 Stage 4: check-in backend

The staff-only `POST /api/checkin` endpoint accepts the event id and signed
ticket token. The current staff account must be explicitly assigned to that
event. Check-in verifies the signed booking reference and paid booking state,
then atomically records `checked_in_at`; repeat scans return the original
timestamp as `409 ALREADY_CHECKED_IN`. Check-in does not change ticket
inventory. SQLite databases are upgraded additively when the server starts.

The endpoint reuses the 30-attempt-per-IP-per-minute limiter, including the
existing explicit trusted-proxy rules. Stage 4 added the backend only; see
[docs/api-examples.md](docs/api-examples.md) for request and response examples.

## Build 9 Stage 5: staff check-in page

Authenticated staff can open `/checkin` to check tickets for event IDs assigned
to them by an organizer. Enter the event ID, then scan into the ticket-token
field with a keyboard-wedge scanner; the scanner types the decoded token like a
keyboard and its Enter key submits the form. Pasting a token and using the
submit button is also supported. The page reports first-use time for duplicate
scans and keeps raw token values and attendee details out of its feedback.

Camera scanning is not supported. The API remains authoritative for staff role,
event assignment, ticket signature and booking eligibility. This frontend stage
does not add the CI workflow or claim final Build 9 completion; see
[docs/build-9.md](docs/build-9.md) for its scope and limitations.

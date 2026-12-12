# Security checklist

This checklist distinguishes controls implemented in the repository from
operational responsibilities. It is not an external security audit.

## Implemented controls

- **Authentication and roles:** Protected requests verify bearer tokens and
  resolve the account's current database role. Public signup creates attendees
  and organizers, not staff.
- **Staff provisioning and assignment:** Staff are created through the
  operator-run `npm run staff:provision` command. Organizers can assign staff
  only to events they own. A staff role alone does not grant event access;
  check-in verifies the current staff role and explicit event assignment.
- **Ticket signing:** Ticket tokens use HMAC-SHA256 and timing-safe signature
  comparison. Their payload contains only the booking reference and issued-at
  timestamp. The signing secret is `TICKET_SIGNING_SECRET`, separate from
  `AUTH_SECRET`; the signer requires at least 32 bytes and has no fallback.
- **Ticket verification and eligibility:** The check-in service obtains the
  booking reference from the verified token. It rejects invalid signatures,
  wrong-event tickets, and bookings that are not paid and eligible, including
  cancelled, refunded, or expired bookings. Repeated check-ins return the
  original check-in timestamp.
- **Atomic check-in:** SQLite uses a `BEGIN IMMEDIATE` transaction and a
  conditional update to persist status and `checked_in_at` together. A test
  exercises competing check-ins through two independent SQLite connections in
  worker threads. There is no dedicated multi-process or concurrent HTTP test.
- **HTTP protections:** Responses use `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`, and a restrictive CSP.
  Inline scripts and `unsafe-eval` are disallowed. The `/docs` policy has
  narrowly scoped Scalar CDN, font, and inline-style allowances required by
  that page; it does not allow inline scripts.
- **Rate limiting:** Login is limited to five attempts per client IP per
  15-minute window. Check-in is limited to 30 attempts per client IP per minute.
  Check-in limiting runs before authentication, signature verification, and
  database access.
- **Client IP handling:** Forwarded IP headers are ignored unless the direct
  peer is explicitly configured in `TRUSTED_PROXY_IPS`. Forwarded addresses are
  validated; malformed values fall back to the direct peer.
- **QR privacy and provenance:** QR payloads contain the signed ticket token,
  whose payload has no attendee or event personal details. The vendored
  `qrcode-generator` source and MIT license are recorded in
  `docs/third-party-notices.md`.
- **Frontend handling:** The check-in frontend sends tokens only in the
  authenticated request body; it does not log or persist ticket tokens. UI
  role checks are presentation only; the API enforces authorization.

## Operational responsibilities and limitations

- Set a unique, stable `AUTH_SECRET` for deployed environments (at least 16
  characters) and a separate, random `TICKET_SIGNING_SECRET` of at least 32
  bytes. Store production values in the deployment platform's secret manager;
  never commit real values or place them in logs. `.env.example` contains blank
  placeholders only.
- If the application is behind a reverse proxy, configure only the exact
  trusted proxy peer IPs in `TRUSTED_PROXY_IPS`. Do not trust arbitrary
  `X-Forwarded-For` values.
- The rate limiter is process-local. Deployments with multiple application
  instances need a shared rate-limit store or equivalent edge protection.
- Ticket tokens carry an issued-at timestamp, but there is no separate
  age-based token-expiry policy. Check-in validates the current booking state,
  including booking expiry, cancellation, and refund status.
- Use HTTPS in deployment and keep Node.js and the host operating system
  updated. The repository does not verify deployment TLS, secret-manager
  configuration, proxy setup, or operating-system security.
- Automated tests and code-level controls do not establish that the system has
  been externally audited. Browser end-to-end and physical scanner/device
  validation have not been performed.

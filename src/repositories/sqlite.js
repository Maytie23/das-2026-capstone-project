import { openDatabase } from '../db/connection.js';
import { newId, referenceCode } from '../domain/ids.js';
import { validateWaitlistQuantity, WAITLIST_OFFER_WINDOW_MS } from '../domain/waitlistPolicy.js';
import { DomainError } from '../domain/errors.js';

// Rows use snake_case columns; the rest of the app uses camelCase objects.
// Empty optional columns (NULL) are left out, the same as in memory.js.
function withoutNulls(record) {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null));
}

const toUser = (row) =>
  row && {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    passwordHash: row.password_hash,
  };

const toEvent = (row) =>
  row && {
    id: row.id,
    organizerId: row.organizer_id,
    title: row.title,
    city: row.city,
    venue: row.venue,
    startsAt: row.starts_at,
    status: row.status,
  };

const toTier = (row) =>
  row && {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    priceCents: row.price_cents,
    capacity: row.capacity,
    sold: row.sold,
    offeredQuantity: row.offered_quantity,
  };

const toWaitlistEntry = (row) =>
  row && {
    id: row.id,
    tierId: row.tier_id,
    userId: row.user_id,
    quantity: row.quantity,
    status: row.status,
    position: row.position,
    createdAt: row.created_at,
  };

const toWaitlistOffer = (row) =>
  row && {
    id: row.id,
    entryId: row.entry_id,
    tierId: row.tier_id,
    userId: row.user_id,
    quantity: row.quantity,
    status: row.status,
    offeredAt: row.offered_at,
    expiresAt: row.expires_at,
    bookingReference: row.booking_reference,
  };

const toBooking = (row) =>
  row &&
  withoutNulls({
    id: row.id,
    reference: row.reference,
    userId: row.user_id,
    eventId: row.event_id,
    tierId: row.tier_id,
    quantity: row.quantity,
    amountCents: row.amount_cents,
    status: row.status,
    chargeId: row.charge_id,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    checkedInAt: row.checked_in_at,
    cancelledAt: row.cancelled_at,
    expiredAt: row.expired_at,
    ...(row.payment_in_progress ? { paymentInProgress: true } : {}),
    paymentAttemptId: row.payment_attempt_id,
    refundAmountCents: row.refund_amount_cents,
    refundedAt: row.refunded_at,
    refundGatewayRefundId: row.refund_gateway_refund_id,
    refundGatewaySucceededAt: row.refund_gateway_succeeded_at,
  });

export function createSqliteRepository({ path, db = openDatabase(path) } = {}) {
  const sql = {
    ensureUser: db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)'),
    insertUser: db.prepare(
      'INSERT INTO users (id, name, email, role, password_hash) VALUES (?, ?, ?, ?, ?)',
    ),
    findUserByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    findUserById: db.prepare('SELECT * FROM users WHERE id = ?'),
    assignStaffToEvent: db.prepare(
      'INSERT OR IGNORE INTO event_staff_assignments (event_id, staff_user_id) VALUES (?, ?)',
    ),
    removeStaffAssignment: db.prepare(
      'DELETE FROM event_staff_assignments WHERE event_id = ? AND staff_user_id = ?',
    ),
    isStaffAssignedToEvent: db.prepare(
      'SELECT 1 FROM event_staff_assignments WHERE event_id = ? AND staff_user_id = ?',
    ),

    insertEvent: db.prepare(
      `INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status)
       SELECT ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM users WHERE id = ? AND role = 'organizer'
       )`,
    ),
    findEvent: db.prepare('SELECT * FROM events WHERE id = ?'),
    updateEvent: db.prepare(
      `UPDATE events SET title = ?, city = ?, venue = ?, starts_at = ?, status = ?
       WHERE id = ?`,
    ),
    listEvents: db.prepare('SELECT * FROM events ORDER BY rowid'),
    listEventsByOrganizer: db.prepare('SELECT * FROM events WHERE organizer_id = ? ORDER BY rowid'),

    insertTier: db.prepare(
      `INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold, offered_quantity)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ),
    findTier: db.prepare('SELECT * FROM ticket_tiers WHERE id = ?'),
    updateTier: db.prepare(
      'UPDATE ticket_tiers SET name = ?, price_cents = ?, capacity = ?, sold = ?, offered_quantity = ? WHERE id = ?',
    ),
    listTiersForEvent: db.prepare('SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY rowid'),

    // THE OVERSELLING FIX. Checking for room and taking the seats happen in one
    // statement, so SQLite does both or neither. If two requests race for the
    // last seat, the second one finds `sold + ? <= capacity` is false and
    // changes no row.
    reserveSeats: db.prepare(
      'UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + offered_quantity + ? <= capacity',
    ),
    releaseSeats: db.prepare('UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?'),

    insertBooking: db.prepare(
      `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents,
                             status, charge_id, created_at, paid_at, cancelled_at,
                             payment_in_progress, payment_attempt_id, expired_at,
                             refund_amount_cents, refunded_at, refund_gateway_refund_id,
                             refund_gateway_succeeded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    findBookingByReference: db.prepare('SELECT * FROM bookings WHERE reference = ?'),
    listBookingsForUser: db.prepare('SELECT * FROM bookings WHERE user_id = ? ORDER BY created_at DESC, rowid DESC'),
    listBookingsForOrganizer: db.prepare(
      `SELECT b.* FROM bookings b
       INNER JOIN events e ON e.id = b.event_id
       WHERE e.organizer_id = ?
       ORDER BY b.created_at DESC, b.reference COLLATE BINARY ASC`,
    ),
    updateBooking: db.prepare(
      `UPDATE bookings SET status = ?, charge_id = ?, paid_at = ?, checked_in_at = ?, cancelled_at = ?,
                           expired_at = ?, refund_amount_cents = ?, refunded_at = ?, refund_gateway_refund_id = ?,
                           refund_gateway_succeeded_at = ?
       WHERE reference = ?`,
    ),
    checkInBooking: db.prepare(
      `UPDATE bookings SET status = 'checked_in', checked_in_at = ?
       WHERE reference = ? AND event_id = ? AND status = 'paid'
         AND checked_in_at IS NULL AND cancelled_at IS NULL AND expired_at IS NULL
         AND refunded_at IS NULL AND refund_gateway_refund_id IS NULL
         AND refund_gateway_succeeded_at IS NULL`,
    ),
    cancelBooking: db.prepare(
      `UPDATE bookings SET status = ?, cancelled_at = ?, payment_in_progress = 0,
                           payment_attempt_id = NULL, expired_at = NULL,
                           refund_amount_cents = ?, refunded_at = ?
       WHERE reference = ? AND status = ?
       AND (status <> 'pending' OR payment_in_progress = 0)
       AND (status <> 'paid' OR (
         refund_amount_cents = ?
         AND (
           refund_amount_cents = 0
           OR (
             refund_gateway_refund_id IS NOT NULL
             AND refund_gateway_succeeded_at IS NOT NULL
           )
         )
       ))`,
    ),
    expirePendingBooking: db.prepare(
      `UPDATE bookings SET status = 'cancelled', cancelled_at = ?, expired_at = ?,
                           payment_in_progress = 0, payment_attempt_id = NULL
       WHERE reference = ? AND status = 'pending' AND payment_in_progress = 0
         AND created_at <= ?`,
    ),
    findEligiblePendingBookings: db.prepare(
      `SELECT * FROM bookings
       WHERE status = 'pending' AND payment_in_progress = 0
         AND created_at <= ?`,
    ),
    prepareRefundAmount: db.prepare(
      `UPDATE bookings SET refund_amount_cents = ?
       WHERE reference = ? AND status = ? AND refund_amount_cents IS NULL`,
    ),
    recordRefundSuccess: db.prepare(
      `UPDATE bookings SET refund_gateway_refund_id = ?, refund_gateway_succeeded_at = ?
       WHERE reference = ? AND status = ? AND refund_amount_cents = ?
         AND refund_gateway_refund_id IS NULL AND refund_gateway_succeeded_at IS NULL`,
    ),
    beginPayment: db.prepare(
      `UPDATE bookings SET payment_in_progress = 1, payment_attempt_id = ?
       WHERE reference = ? AND status = ? AND payment_in_progress = 0`,
    ),
    completePayment: db.prepare(
      `UPDATE bookings SET status = 'paid', charge_id = ?, paid_at = ?,
                           payment_in_progress = 0, payment_attempt_id = NULL
       WHERE reference = ? AND status = ? AND payment_in_progress = 1 AND payment_attempt_id = ?`,
    ),
    failPayment: db.prepare(
      `UPDATE bookings SET payment_in_progress = 0, payment_attempt_id = NULL
       WHERE reference = ? AND status = ? AND payment_in_progress = 1 AND payment_attempt_id = ?`,
    ),
    findWaitlistEntry: db.prepare('SELECT * FROM waitlist_entries WHERE id = ?'),
    findWaitlistEntryActive: db.prepare(
      `SELECT * FROM waitlist_entries
       WHERE tier_id = ? AND user_id = ? AND status IN ('waiting', 'offered')`,
    ),
    maxWaitlistPosition: db.prepare(
      'SELECT COALESCE(MAX(position), 0) AS position FROM waitlist_entries WHERE tier_id = ?',
    ),
    insertWaitlistEntry: db.prepare(
      `INSERT INTO waitlist_entries (id, tier_id, user_id, quantity, status, position, created_at)
       VALUES (?, ?, ?, ?, 'waiting', ?, ?)`,
    ),
    updateWaitlistEntryStatus: db.prepare(
      'UPDATE waitlist_entries SET status = ? WHERE id = ?',
    ),
    leaveWaitlistEntry: db.prepare(
      `UPDATE waitlist_entries SET status = 'left'
       WHERE id = ? AND user_id = ? AND status = 'waiting'`,
    ),
    listWaitlistEntriesForUser: db.prepare(
      'SELECT * FROM waitlist_entries WHERE user_id = ? ORDER BY position',
    ),
    findWaitingEntry: db.prepare(
      `SELECT * FROM waitlist_entries
       WHERE tier_id = ? AND status = 'waiting'
       ORDER BY position ASC LIMIT 1`,
    ),
    insertWaitlistOffer: db.prepare(
      `INSERT INTO waitlist_offers
       (id, entry_id, tier_id, user_id, quantity, status, offered_at, expires_at, booking_reference)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL)`,
    ),
    findWaitlistOffer: db.prepare('SELECT * FROM waitlist_offers WHERE id = ?'),
    findActiveOffersForExpiry: db.prepare(
      `SELECT * FROM waitlist_offers
       WHERE status = 'active' AND expires_at <= ?`,
    ),
    expireWaitlistOffer: db.prepare(
      `UPDATE waitlist_offers SET status = 'expired'
       WHERE id = ? AND status = 'active'`,
    ),
    declineWaitlistOffer: db.prepare(
      `UPDATE waitlist_offers SET status = 'declined'
       WHERE id = ? AND status = 'active'`,
    ),
    acceptWaitlistOffer: db.prepare(
      `UPDATE waitlist_offers SET status = 'accepted', booking_reference = ?
       WHERE id = ? AND status = 'active' AND expires_at > ?`,
    ),
    reserveOfferedSeats: db.prepare(
      `UPDATE ticket_tiers SET offered_quantity = offered_quantity + ?
       WHERE id = ? AND sold + offered_quantity + ? <= capacity`,
    ),
    releaseOfferedSeats: db.prepare(
      `UPDATE ticket_tiers SET offered_quantity = offered_quantity - ?
       WHERE id = ? AND offered_quantity >= ?`,
    ),
    acceptOfferedSeats: db.prepare(
      `UPDATE ticket_tiers SET sold = sold + ?, offered_quantity = offered_quantity - ?
       WHERE id = ? AND offered_quantity >= ? AND sold + ? <= capacity`,
    ),
  };

  const findEvent = (id) => toEvent(sql.findEvent.get(id));
  const findTier = (id) => toTier(sql.findTier.get(id));
  const findBooking = (reference) => toBooking(sql.findBookingByReference.get(reference));
  const saveBooking = (booking) => {
    sql.ensureUser.run(booking.userId);
    sql.insertBooking.run(
      booking.id,
      booking.reference,
      booking.userId,
      booking.eventId,
      booking.tierId,
      booking.quantity,
      booking.amountCents,
      booking.status,
      booking.chargeId ?? null,
      booking.createdAt,
      booking.paidAt ?? null,
      booking.cancelledAt ?? null,
      booking.paymentInProgress ? 1 : 0,
      booking.paymentAttemptId ?? null,
      booking.expiredAt ?? null,
      booking.refundAmountCents ?? null,
      booking.refundedAt ?? null,
      booking.refundGatewayRefundId ?? null,
      booking.refundGatewaySucceededAt ?? null,
    );
    return findBooking(booking.reference);
  };

  function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (findBooking(reference));
    return reference;
  }

  function offerNextForTierLocked(tierId, now) {
    const created = [];
    while (true) {
      const tier = findTier(tierId);
      if (!tier) break;
      const available = tier.capacity - tier.sold - (tier.offeredQuantity ?? 0);
      if (available <= 0) break;
      const headRow = sql.findWaitingEntry.get(tierId);
      if (!headRow || headRow.quantity > available) break;
      const head = toWaitlistEntry(headRow);
      const offeredAt = new Date(now instanceof Date ? now : new Date(now)).toISOString();
      const expiresAt = new Date(Date.parse(offeredAt) + WAITLIST_OFFER_WINDOW_MS).toISOString();
      if (
        sql.reserveOfferedSeats.run(head.quantity, tierId, head.quantity).changes !== 1
      ) break;
      sql.updateWaitlistEntryStatus.run('offered', head.id);
      const offerId = newId();
      sql.insertWaitlistOffer.run(
        offerId,
        head.id,
        tierId,
        head.userId,
        head.quantity,
        offeredAt,
        expiresAt,
      );
      created.push({
        id: offerId,
        entryId: head.id,
        tierId,
        userId: head.userId,
        quantity: head.quantity,
        status: 'active',
        offeredAt,
        expiresAt,
      });
    }
    return created;
  }

  function expireOffersLocked(now) {
    const nowIso = new Date(now instanceof Date ? now : new Date(now)).toISOString();
    const rows = sql.findActiveOffersForExpiry.all(nowIso);
    const affected = new Set();
    for (const row of rows) {
      if (sql.expireWaitlistOffer.run(row.id).changes !== 1) continue;
      if (sql.releaseOfferedSeats.run(row.quantity, row.tier_id, row.quantity).changes !== 1) {
        throw new Error('Offer inventory could not be released');
      }
      sql.updateWaitlistEntryStatus.run('expired', row.entry_id);
      affected.add(row.tier_id);
    }
    return affected;
  }

  return {
    async insertUser(user) {
      sql.insertUser.run(user.id, user.name, user.email, user.role, user.passwordHash);
      return toUser(sql.findUserById.get(user.id));
    },
    async findUserByEmail(email) {
      return toUser(sql.findUserByEmail.get(email));
    },
    async findUserById(id) {
      return toUser(sql.findUserById.get(id));
    },
    async assignStaffToEvent(eventId, staffUserId) {
      return sql.assignStaffToEvent.run(eventId, staffUserId).changes === 1;
    },
    async removeStaffAssignment(eventId, staffUserId) {
      return sql.removeStaffAssignment.run(eventId, staffUserId).changes === 1;
    },
    async isStaffAssignedToEvent(eventId, staffUserId) {
      return Boolean(sql.isStaffAssignedToEvent.get(eventId, staffUserId));
    },

    async insertEvent(event) {
      const inserted = sql.insertEvent.run(
        event.id,
        event.organizerId,
        event.title,
        event.city,
        event.venue,
        event.startsAt,
        event.status,
        event.organizerId,
      );
      if (inserted.changes !== 1) {
        const organizer = toUser(sql.findUserById.get(event.organizerId));
        if (!organizer) throw new DomainError('UNAUTHENTICATED', 'Organizer account is no longer available');
        throw new DomainError('FORBIDDEN', 'Only organizer accounts can create events');
      }
      return findEvent(event.id);
    },
    async findEvent(id) {
      return findEvent(id);
    },
    async updateEvent(event) {
      sql.updateEvent.run(event.title, event.city, event.venue, event.startsAt, event.status, event.id);
      return findEvent(event.id);
    },
    async listEvents() {
      return sql.listEvents.all().map(toEvent);
    },
    async listEventsByOrganizer(organizerId) {
      return sql.listEventsByOrganizer.all(organizerId).map(toEvent);
    },

    async insertTier(tier) {
      sql.insertTier.run(tier.id, tier.eventId, tier.name, tier.priceCents, tier.capacity, tier.sold, tier.offeredQuantity ?? 0);
      return findTier(tier.id);
    },
    async findTier(id) {
      return findTier(id);
    },
    async updateTier(tier) {
      sql.updateTier.run(tier.name, tier.priceCents, tier.capacity, tier.sold, tier.offeredQuantity ?? 0, tier.id);
      return findTier(tier.id);
    },
    async listTiersForEvent(eventId) {
      return sql.listTiersForEvent.all(eventId).map(toTier);
    },

    // true if the seats were taken, false if there was not enough room.
    async reserveSeats(tierId, quantity) {
      return sql.reserveSeats.run(quantity, tierId, quantity).changes === 1;
    },
    // true if the seats were given back.
    async releaseSeats(tierId, quantity) {
      return sql.releaseSeats.run(quantity, tierId, quantity).changes === 1;
    },

    // Reserve inventory and save its booking as one database operation.
    async reserveSeatsAndInsertBooking(booking) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const reserved = sql.reserveSeats.run(
          booking.quantity,
          booking.tierId,
          booking.quantity,
        ).changes === 1;
        if (!reserved) {
          db.exec('ROLLBACK');
          return undefined;
        }

        const saved = saveBooking(booking);
        db.exec('COMMIT');
        return saved;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    async insertBooking(booking) {
      return saveBooking(booking);
    },
    async findBookingByReference(reference) {
      return findBooking(reference);
    },
    async listBookingsForUser(userId) {
      return sql.listBookingsForUser.all(userId).map(toBooking);
    },
    async listBookingsForOrganizer(organizerId) {
      return sql.listBookingsForOrganizer.all(organizerId).map(toBooking);
    },
    async updateBooking(booking) {
      sql.updateBooking.run(
        booking.status,
        booking.chargeId ?? null,
        booking.paidAt ?? null,
        booking.checkedInAt ?? null,
        booking.cancelledAt ?? null,
        booking.expiredAt ?? null,
        booking.refundAmountCents ?? null,
        booking.refundedAt ?? null,
        booking.refundGatewayRefundId ?? null,
        booking.refundGatewaySucceededAt ?? null,
        booking.reference,
      );
      return findBooking(booking.reference);
    },
    async checkInBooking(reference, eventId, checkedInAt) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const checkedIn = sql.checkInBooking.run(checkedInAt, reference, eventId).changes === 1;
        const booking = findBooking(reference);
        db.exec('COMMIT');
        return { checkedIn, booking };
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async beginPayment(reference, expectedStatus, paymentAttemptId) {
      sql.beginPayment.run(paymentAttemptId, reference, expectedStatus);
      const processing = findBooking(reference);
      if (
        !processing
        || processing.status !== expectedStatus
        || !processing.paymentInProgress
        || !processing.paymentAttemptId
      ) {
        return undefined;
      }
      return processing;
    },
    async completePayment(reference, expectedStatus, paymentAttemptId, chargeId, paidAt) {
      sql.completePayment.run(
        chargeId,
        paidAt,
        reference,
        expectedStatus,
        paymentAttemptId,
      );
      const saved = findBooking(reference);
      if (
        saved?.status === 'paid'
        && saved.chargeId === chargeId
      ) {
        return saved;
      }
      return undefined;
    },
    async failPayment(reference, expectedStatus, paymentAttemptId) {
      sql.failPayment.run(reference, expectedStatus, paymentAttemptId);
      return findBooking(reference);
    },
    async joinWaitlist(tierId, userId, quantity, createdAt) {
      validateWaitlistQuantity(quantity);
      db.exec('BEGIN IMMEDIATE');
      try {
        sql.ensureUser.run(userId);
        const tier = findTier(tierId);
        if (!tier) {
          db.exec('ROLLBACK');
          throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        }
        if (tier.sold < tier.capacity) {
          db.exec('ROLLBACK');
          throw new DomainError('NOT_SOLD_OUT', 'Seats are still available, so book instead');
        }
        if (sql.findWaitlistEntryActive.get(tierId, userId)) {
          db.exec('ROLLBACK');
          throw new DomainError('ALREADY_ON_WAITLIST', 'You already have an active waitlist entry');
        }
        const position = sql.maxWaitlistPosition.get(tierId).position + 1;
        const id = newId();
        sql.insertWaitlistEntry.run(id, tierId, userId, quantity, position, createdAt);
        db.exec('COMMIT');
        return toWaitlistEntry(sql.findWaitlistEntry.get(id));
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async leaveWaitlist(entryId, userId) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const entry = sql.findWaitlistEntry.get(entryId);
        if (!entry) {
          db.exec('ROLLBACK');
          return undefined;
        }
        if (entry.user_id !== userId) {
          db.exec('ROLLBACK');
          throw new DomainError('FORBIDDEN', 'You cannot remove another attendee waitlist entry');
        }
        if (entry.status !== 'waiting') {
          db.exec('ROLLBACK');
          throw new DomainError('INVALID_TRANSITION', 'An offered or inactive waitlist entry cannot be removed');
        }
        sql.leaveWaitlistEntry.run(entryId, userId);
        db.exec('COMMIT');
        return toWaitlistEntry(sql.findWaitlistEntry.get(entryId));
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async listWaitlistForUser(userId) {
      const entries = sql.listWaitlistEntriesForUser.all(userId).map(toWaitlistEntry);
      const offers = db.prepare(
        'SELECT * FROM waitlist_offers WHERE user_id = ? ORDER BY offered_at',
      ).all(userId).map(toWaitlistOffer);
      return { entries, offers };
    },
    async findWaitlistOffer(offerId) {
      return toWaitlistOffer(sql.findWaitlistOffer.get(offerId));
    },
    async expireWaitlistOffersAndAdvance(now) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const nowDate = now instanceof Date ? now : new Date(now);
        const affected = expireOffersLocked(nowDate);
        const advanced = [];
        for (const tierId of affected) {
          advanced.push(...offerNextForTierLocked(tierId, nowDate));
        }
        db.exec('COMMIT');
        return advanced;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async declineWaitlistOffer(offerId, userId, now) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = sql.findWaitlistOffer.get(offerId);
        if (!row) {
          db.exec('ROLLBACK');
          return undefined;
        }
        if (row.user_id !== userId) {
          db.exec('ROLLBACK');
          throw new DomainError('FORBIDDEN', 'You cannot decline another attendee offer');
        }
        const nowDate = now instanceof Date ? now : new Date(now);
        if (row.status !== 'active' || nowDate.getTime() >= Date.parse(row.expires_at)) {
          if (row.status === 'active') {
            const affected = expireOffersLocked(nowDate);
            for (const tierId of affected) offerNextForTierLocked(tierId, nowDate);
          }
          db.exec('COMMIT');
          throw new DomainError('OFFER_EXPIRED', 'The offer has expired');
        }
        if (sql.declineWaitlistOffer.run(offerId).changes !== 1) {
          db.exec('ROLLBACK');
          throw new DomainError('INVALID_TRANSITION', 'The offer is no longer valid');
        }
        if (sql.releaseOfferedSeats.run(row.quantity, row.tier_id, row.quantity).changes !== 1) {
          throw new Error('Offer inventory could not be released');
        }
        sql.updateWaitlistEntryStatus.run('declined', row.entry_id);
        offerNextForTierLocked(row.tier_id, nowDate);
        db.exec('COMMIT');
        return toWaitlistOffer(sql.findWaitlistOffer.get(offerId));
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async acceptWaitlistOffer(offerId, userId, now) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = sql.findWaitlistOffer.get(offerId);
        if (!row) {
          db.exec('ROLLBACK');
          return undefined;
        }
        if (row.user_id !== userId) {
          db.exec('ROLLBACK');
          throw new DomainError('FORBIDDEN', 'You cannot accept another attendee offer');
        }
        const nowDate = now instanceof Date ? now : new Date(now);
        if (row.status !== 'active') {
          db.exec('ROLLBACK');
          if (row.status === 'expired') throw new DomainError('OFFER_EXPIRED', 'The offer has expired');
          throw new DomainError('INVALID_TRANSITION', 'The offer is no longer valid');
        }
        if (nowDate.getTime() >= Date.parse(row.expires_at)) {
          const affected = expireOffersLocked(nowDate);
          for (const tierId of affected) offerNextForTierLocked(tierId, nowDate);
          db.exec('COMMIT');
          throw new DomainError('OFFER_EXPIRED', 'The offer has expired');
        }
        const tier = findTier(row.tier_id);
        if (!tier || tier.offeredQuantity < row.quantity) {
          db.exec('ROLLBACK');
          throw new DomainError('INVALID_TRANSITION', 'The offer is no longer valid');
        }
        const event = findEvent(tier.eventId);
        if (!event || event.status !== 'published') {
          db.exec('ROLLBACK');
          throw new DomainError('INVALID_STATE', 'The event is no longer accepting bookings');
        }
        const bookingReference = uniqueReference();
        if (
          sql.acceptWaitlistOffer.run(
            bookingReference,
            offerId,
            nowDate.toISOString(),
          ).changes !== 1
        ) {
          db.exec('ROLLBACK');
          throw new DomainError('INVALID_TRANSITION', 'The offer is no longer valid');
        }
        if (
          sql.acceptOfferedSeats.run(
            row.quantity,
            row.quantity,
            row.tier_id,
            row.quantity,
            row.quantity,
          ).changes !== 1
        ) {
          throw new Error('Offer inventory could not be accepted');
        }
        sql.updateWaitlistEntryStatus.run('accepted', row.entry_id);
        const booking = {
          id: newId(),
          reference: bookingReference,
          userId,
          eventId: tier.eventId,
          tierId: row.tier_id,
          quantity: row.quantity,
          amountCents: tier.priceCents * row.quantity,
          status: 'pending',
          createdAt: nowDate.toISOString(),
        };
        const saved = saveBooking(booking);
        db.exec('COMMIT');
        return saved;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async expirePendingBookingAndReleaseSeats(reference, nowIso, expiredAt) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const nowTime = Date.parse(nowIso);
        if (!Number.isFinite(nowTime)) throw new Error('Invalid expiry time');
        const eligibleCutoff = new Date(nowTime - 15 * 60 * 1000).toISOString();
        const changed = sql.expirePendingBooking.run(
          expiredAt,
          expiredAt,
          reference,
          eligibleCutoff,
        ).changes === 1;
        if (!changed) {
          db.exec('ROLLBACK');
          return undefined;
        }
        const expired = findBooking(reference);
        const released = sql.releaseSeats.run(
          expired.quantity,
          expired.tierId,
          expired.quantity,
        ).changes === 1;
        if (!released) throw new Error('Booking inventory could not be released');
        offerNextForTierLocked(expired.tierId, new Date(nowTime));
        db.exec('COMMIT');
        return findBooking(reference);
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async expirePendingBookingsAndReleaseSeats(now) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const nowTime = now instanceof Date ? now.getTime() : Date.parse(now);
        if (!Number.isFinite(nowTime)) throw new Error('Invalid expiry time');
        const eligibleCutoff = new Date(nowTime - 15 * 60 * 1000).toISOString();
        const expiredAt = new Date(nowTime).toISOString();
        const eligible = sql.findEligiblePendingBookings.all(eligibleCutoff);
        const expired = [];
        for (const row of eligible) {
          const changed = sql.expirePendingBooking.run(
            expiredAt,
            expiredAt,
            row.reference,
            eligibleCutoff,
          ).changes === 1;
          if (!changed) continue;
          const released = sql.releaseSeats.run(
            row.quantity,
            row.tier_id,
            row.quantity,
          ).changes === 1;
          if (!released) throw new Error('Booking inventory could not be released');
          offerNextForTierLocked(row.tier_id, new Date(nowTime));
          expired.push(findBooking(row.reference));
        }
        db.exec('COMMIT');
        return expired;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },
    async prepareRefundAmount(reference, expectedStatus, refundAmountCents) {
      sql.prepareRefundAmount.run(refundAmountCents, reference, expectedStatus);
      const prepared = findBooking(reference);
      if (
        !prepared
        || prepared.status !== expectedStatus
        || prepared.refundAmountCents === undefined
        || prepared.refundAmountCents === null
      ) {
        return undefined;
      }
      return prepared;
    },
    async recordRefundSuccess(reference, expectedStatus, refundAmountCents, refundId, succeededAt) {
      sql.recordRefundSuccess.run(
        refundId,
        succeededAt,
        reference,
        expectedStatus,
        refundAmountCents,
      );
      const saved = findBooking(reference);
      if (
        !saved
        || saved.status !== expectedStatus
        || saved.refundAmountCents !== refundAmountCents
        || saved.refundGatewayRefundId !== refundId
        || saved.refundGatewaySucceededAt == null
      ) {
        return undefined;
      }
      return saved;
    },
    async cancelBookingAndReleaseSeats(booking, expectedStatus) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = findBooking(booking.reference);
        if (!current || current.status !== expectedStatus) {
          db.exec('ROLLBACK');
          return undefined;
        }

        const changed = sql.cancelBooking.run(
          booking.status,
          booking.cancelledAt,
          booking.refundAmountCents ?? null,
          booking.refundedAt ?? null,
          booking.reference,
          expectedStatus,
          booking.refundAmountCents ?? null,
        ).changes === 1;
        if (!changed) {
          db.exec('ROLLBACK');
          return undefined;
        }

        const released = sql.releaseSeats.run(
          current.quantity,
          current.tierId,
          current.quantity,
        ).changes === 1;
        if (!released) throw new Error('Booking inventory could not be released');
        offerNextForTierLocked(current.tierId, new Date(booking.cancelledAt));

        const saved = findBooking(booking.reference);
        db.exec('COMMIT');
        return saved;
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // SQLite may already have rolled back the transaction.
        }
        throw error;
      }
    },

    close() {
      if (db.isOpen) db.close();
    },
  };
}

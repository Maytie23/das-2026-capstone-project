// Build 5: the SQLite repository and the constraints in src/db/schema.sql.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { openDatabase } from '../src/db/connection.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';
import { ensureTestOrganizer } from './repositoryFixtures.js';

function services(repository) {
  return {
    events: createEventService({ repository }),
    bookings: createBookingService({ repository, paymentGateway: createMockPaymentGateway() }),
  };
}

async function publishedTier(events, repository, tier = {}) {
  await ensureTestOrganizer(repository);
  const event = await events.createEvent('org-1', { title: 'Lagos Tech Meetup', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
  const added = await events.addTier('org-1', event.id, { name: 'General', priceCents: 500000, capacity: 5, ...tier });
  await events.publishEvent('org-1', event.id);
  return { event, tier: added };
}

describe('SQLite repository', () => {
  it('migrates refund metadata columns and repository writes on a pre-Build 8 database', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-'));
    const path = join(directory, 'ticketing.db');
    let legacy;
    let migrated;
    let repository;
    try {
      legacy = new DatabaseSync(path);
      legacy.exec(`
        CREATE TABLE bookings (
          id TEXT PRIMARY KEY,
          reference TEXT NOT NULL UNIQUE,
          user_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          tier_id TEXT NOT NULL,
          quantity INTEGER NOT NULL,
          amount_cents INTEGER NOT NULL,
          status TEXT NOT NULL,
          charge_id TEXT,
          created_at TEXT NOT NULL,
          paid_at TEXT,
          cancelled_at TEXT
        )
      `);
      legacy.exec(`
        INSERT INTO bookings (
          id, reference, user_id, event_id, tier_id, quantity, amount_cents,
          status, charge_id, created_at, paid_at, cancelled_at
        ) VALUES (
          'legacy-booking', 'LEGACY01', 'ada', 'legacy-event', 'legacy-tier',
          1, 500, 'paid', 'ch_legacy', '2026-12-01T12:00:00.000Z',
          '2026-12-01T12:05:00.000Z', NULL
        );
      `);
      legacy.close();

      migrated = openDatabase(path);
      const columns = migrated.prepare('PRAGMA table_info(bookings)').all().map((column) => column.name);
      const tierColumns = migrated.prepare('PRAGMA table_info(ticket_tiers)').all().map((column) => column.name);
      assert.ok(tierColumns.includes('offered_quantity'));
      assert.ok(columns.includes('payment_in_progress'));
      assert.ok(columns.includes('payment_attempt_id'));
      assert.ok(columns.includes('expired_at'));
      assert.ok(columns.includes('refund_amount_cents'));
      assert.ok(columns.includes('refunded_at'));
      assert.ok(columns.includes('refund_gateway_refund_id'));
      assert.ok(columns.includes('refund_gateway_succeeded_at'));
      assert.ok(columns.includes('checked_in_at'));
      const waitlistTables = migrated.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'waitlist_%'",
      ).all().map((row) => row.name);
      assert.ok(waitlistTables.includes('waitlist_entries'));
      assert.ok(waitlistTables.includes('waitlist_offers'));
      const assignmentTables = migrated.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'event_staff_assignments'",
      ).all().map((row) => row.name);
      assert.deepEqual(assignmentTables, ['event_staff_assignments']);
      repository = createSqliteRepository({ db: migrated });
      const saved = await repository.findBookingByReference('LEGACY01');
      assert.equal(saved.id, 'legacy-booking');
      assert.equal(saved.reference, 'LEGACY01');
      assert.equal(saved.userId, 'ada');
      assert.equal(saved.eventId, 'legacy-event');
      assert.equal(saved.tierId, 'legacy-tier');
      assert.equal(saved.quantity, 1);
      assert.equal(saved.amountCents, 500);
      assert.equal(saved.status, 'paid');
      assert.equal(saved.chargeId, 'ch_legacy');
      assert.equal(saved.createdAt, '2026-12-01T12:00:00.000Z');
      assert.equal(saved.paidAt, '2026-12-01T12:05:00.000Z');
      assert.equal(saved.cancelledAt, undefined);
      assert.notEqual(saved.paymentInProgress, true);
      assert.equal(saved.paymentAttemptId, undefined);
      assert.equal(saved.refundAmountCents, undefined);
      assert.equal(saved.refundedAt, undefined);
      assert.equal(saved.refundGatewayRefundId, undefined);
      assert.equal(saved.refundGatewaySucceededAt, undefined);
      assert.equal(saved.checkedInAt, undefined);
      const updated = await repository.updateBooking({
        ...saved,
        paidAt: '2026-12-01T12:06:00.000Z',
        refundGatewayRefundId: 'rf_legacy',
        refundGatewaySucceededAt: '2026-12-01T12:01:00.000Z',
      });
      assert.equal(updated.paidAt, '2026-12-01T12:06:00.000Z');
      assert.equal(updated.refundGatewayRefundId, 'rf_legacy');
      assert.equal(updated.refundGatewaySucceededAt, '2026-12-01T12:01:00.000Z');
    } finally {
      if (repository) repository.close();
      else if (migrated && migrated.isOpen) migrated.close();
      if (legacy && legacy.isOpen) legacy.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps its data after the database is closed and opened again (a server restart)', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-'));
    const path = join(directory, 'ticketing.db');
    try {
      const first = createSqliteRepository({ path });
      const { events, bookings } = services(first);
      const { event, tier } = await publishedTier(events, first);
      const booking = await bookings.book('ada', { tierId: tier.id, quantity: 2 });
      await bookings.pay('ada', booking.reference, { paymentToken: 'tok_success' });
      first.close();

      const second = createSqliteRepository({ path });
      const again = services(second);
      const view = await again.events.getEvent('someone', event.id);
      assert.equal(view.title, 'Lagos Tech Meetup');
      assert.equal(view.tiers[0].seatsLeft, 3);
      const saved = await again.bookings.getBooking('ada', booking.reference);
      assert.equal(saved.status, 'paid');
      assert.equal(saved.quantity, 2);
      second.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('allows exactly one check-in across independent SQLite connections and persists the first timestamp', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-checkin-race-'));
    const path = join(directory, 'ticketing.db');
    let repository;
    const workers = [];
    try {
      repository = createSqliteRepository({ path });
      const { events, bookings } = services(repository);
      const { event, tier } = await publishedTier(events, repository);
      const booking = await bookings.book('checkin-attendee', { tierId: tier.id, quantity: 1 });
      await bookings.pay('checkin-attendee', booking.reference, { paymentToken: 'tok_success' });
      repository.close();
      repository = undefined;

      for (let index = 0; index < 2; index += 1) {
        const worker = new Worker(new URL('../scripts/checkin-race-worker.js', import.meta.url), {
          workerData: {
            path,
            reference: booking.reference,
            eventId: event.id,
            checkedInAt: `2026-12-05T17:00:0${index}.000Z`,
          },
        });
        workers.push(worker);
        await new Promise((resolve, reject) => {
          worker.on('message', (message) => {
            if (message.type === 'ready') resolve();
            if (message.type === 'error') reject(new Error(message.message));
          });
          worker.once('error', reject);
        });
      }

      const workerResults = workers.map((worker) => new Promise((resolve, reject) => {
        worker.on('message', (message) => {
          if (message.type === 'result') resolve(message.result);
          if (message.type === 'error') reject(new Error(message.message));
        });
        worker.once('error', reject);
      }));
      for (const worker of workers) worker.postMessage('start');
      const checkedIn = await Promise.all(workerResults);

      assert.equal(checkedIn.filter((result) => result.checkedIn).length, 1);
      assert.equal(checkedIn.filter((result) => !result.checkedIn).length, 1);
      assert.equal(checkedIn[0].status, 'checked_in');
      assert.equal(checkedIn[0].checkedInAt, checkedIn[1].checkedInAt);

      repository = createSqliteRepository({ path });
      const persisted = await repository.findBookingByReference(booking.reference);
      assert.equal(persisted.status, 'checked_in');
      assert.equal(persisted.checkedInAt, checkedIn[0].checkedInAt);
    } finally {
      for (const worker of workers) await worker.terminate();
      repository?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('returns records shaped like the in-memory repository, without empty fields', async () => {
    const repository = createSqliteRepository();
    const { events, bookings } = services(repository);
    const { tier } = await publishedTier(events, repository);
    const booking = await bookings.book('ada', { tierId: tier.id, quantity: 1 });
    const stored = await repository.findBookingByReference(booking.reference);
    assert.deepEqual(Object.keys(stored).sort(), [
      'amountCents', 'createdAt', 'eventId', 'id', 'quantity', 'reference', 'status', 'tierId', 'userId',
    ]);
    assert.equal(await repository.findTier('missing'), undefined);
    repository.close();
  });

  it('treats a value that looks like SQL as plain text (placeholders, not string joining)', async () => {
    const repository = createSqliteRepository();
    const { events } = services(repository);
    const title = "Robert'); DROP TABLE events; --";
    await ensureTestOrganizer(repository);
    const created = await events.createEvent('org-1', { title, city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' });
    assert.equal((await repository.findEvent(created.id)).title, title);
    assert.equal(await repository.findEvent("' OR '1'='1"), undefined);
    assert.equal((await repository.listEvents()).length, 1);
    repository.close();
  });

  it('reserveSeats takes seats only while there is room, and releaseSeats gives them back', async () => {
    const repository = createSqliteRepository();
    const { events } = services(repository);
    const { tier } = await publishedTier(events, repository, { capacity: 3 });
    assert.equal(await repository.reserveSeats(tier.id, 2), true);
    assert.equal(await repository.reserveSeats(tier.id, 2), false);
    assert.equal(await repository.reserveSeats(tier.id, 1), true);
    assert.equal((await repository.findTier(tier.id)).sold, 3);
    assert.equal(await repository.releaseSeats(tier.id, 3), true);
    assert.equal(await repository.releaseSeats(tier.id, 1), false); // never below 0
    assert.equal((await repository.findTier(tier.id)).sold, 0);
    repository.close();
  });

  it('rolls back the seat reservation and user row if booking insertion fails', async () => {
    const db = openDatabase();
    const repository = createSqliteRepository({ db });
    try {
      const { events, bookings } = services(repository);
      const { tier } = await publishedTier(events, repository, { capacity: 1 });
      db.exec(`
        CREATE TRIGGER reject_booking_insert
        BEFORE INSERT ON bookings
        BEGIN
          SELECT RAISE(ABORT, 'booking insert blocked for test');
        END;
      `);

      await assert.rejects(
        bookings.book('ada', { tierId: tier.id, quantity: 1 }),
        /booking insert blocked for test/,
      );

      assert.equal((await repository.findTier(tier.id)).sold, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM bookings WHERE tier_id = ?').get(tier.id).count, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users WHERE id = ?').get('ada').count, 0);
    } finally {
      repository.close();
    }
  });
});

describe('database constraints', () => {
  function seededDatabase() {
    const db = openDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('org-1');
    db.prepare(
      "INSERT INTO events (id, organizer_id, title, city, starts_at) VALUES ('e1', 'org-1', 'T', 'Lagos', '2026-12-05')",
    ).run();
    db.prepare(
      "INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('t1', 'e1', 'General', 100, 2)",
    ).run();
    return db;
  }

  it('CHECK refuses to store more seats sold than the capacity, or fewer than 0', () => {
    const db = seededDatabase();
    assert.throws(() => db.prepare("UPDATE ticket_tiers SET sold = 3 WHERE id = 't1'").run(), /CHECK constraint failed/);
    assert.throws(() => db.prepare("UPDATE ticket_tiers SET sold = -1 WHERE id = 't1'").run(), /CHECK constraint failed/);
    db.close();
  });

  it('CHECK refuses money that is not whole cents, and unknown statuses', () => {
    const db = seededDatabase();
    assert.throws(
      () => db.prepare("INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('t2', 'e1', 'X', 9.99, 1)").run(),
      /CHECK constraint failed/,
    );
    assert.throws(() => db.prepare("UPDATE events SET status = 'archived' WHERE id = 'e1'").run(), /CHECK constraint failed/);
    db.close();
  });

  it('FOREIGN KEY refuses a booking for a tier that does not exist', () => {
    const db = seededDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('ada');
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
             VALUES ('b1', 'ABCDEFGH', 'ada', 'e1', 'no-such-tier', 1, 100, 'pending', '2026-01-01')`,
          )
          .run(),
      /FOREIGN KEY constraint failed/,
    );
    db.close();
  });

  it('UNIQUE refuses two bookings with the same reference', () => {
    const db = seededDatabase();
    db.prepare('INSERT INTO users (id) VALUES (?)').run('ada');
    const insert = db.prepare(
      `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, created_at)
       VALUES (?, 'ABCDEFGH', 'ada', 'e1', 't1', 1, 100, 'pending', '2026-01-01')`,
    );
    insert.run('b1');
    assert.throws(() => insert.run('b2'), /UNIQUE constraint failed/);
    db.close();
  });
});

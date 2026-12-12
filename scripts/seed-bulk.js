import { DATABASE_PATH } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createAuthService } from '../src/services/authService.js';
import { addBulkEvents } from './lib/bulkEvents.js';

const COUNT = Number(process.argv[2] ?? 2000);
if (!Number.isInteger(COUNT) || COUNT < 1 || COUNT > 1_000_000) {
  console.error('Give a whole number of events between 1 and 1,000,000, for example: npm run seed:bulk -- 5000');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true') {
  console.error('The bulk demo seed is local-only. Set ALLOW_DEMO_SEED=true outside production to run it.');
  process.exit(1);
}

const db = openDatabase(DATABASE_PATH);
const repository = createSqliteRepository({ db });
try {
  const auth = createAuthService({ repository, authSecret: 'seed-script-not-used-for-tokens' });
  const organizer =
    (await repository.findUserByEmail('organizer@demo.test')) ??
    (await auth.signup({ name: 'Demo Organizer', email: 'organizer@demo.test', password: 'demo-password-1', role: 'organizer' })).user;

  const startedAt = performance.now();
  const tiers = addBulkEvents(db, organizer.id, COUNT);
  const ms = performance.now() - startedAt;
  const total = db.prepare("SELECT COUNT(*) AS n FROM events WHERE status = 'published'").get().n;
  console.log(`Added ${COUNT} events and ${tiers} ticket tiers in ${ms.toFixed(0)} ms.`);
  console.log(`The database now has ${total} published events: ${DATABASE_PATH}`);
} finally {
  repository.close();
}

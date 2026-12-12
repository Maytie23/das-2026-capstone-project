import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createAppServer } from './http/app.js';
import { Router } from './http/router.js';
import { registerApiRoutes } from './http/routes.js';
import { createMockPaymentGateway } from './lib/mockPaymentGateway.js';
import { createSqliteRepository } from './repositories/sqlite.js';
import { createBookingService } from './services/bookingService.js';
import { createEventService } from './services/eventService.js';
import { AUTH_SECRET, DATABASE_PATH, PORT, TICKET_SIGNING_SECRET, TRUSTED_PROXY_IPS } from './config.js';
import { createAuthService } from './services/authService.js';
import { createMaintenanceJob } from './jobs/maintenance.js';
import { createWaitlistService } from './services/waitlistService.js';
import { createTicketTokenSigner } from './lib/ticketToken.js';
import { createCheckInService } from './services/checkinService.js';

// The one place where the layers are wired together. Tests call this too, and
// can pass in their own repository or payment gateway. With no repository, it
// uses an empty SQLite database in memory.
export function createTicketingServer({
  repository = createSqliteRepository(),
  paymentGateway = createMockPaymentGateway(),
  now,
  trustedProxyIps = TRUSTED_PROXY_IPS,
  // The secret that signs login tokens. Tests pass their own.
  authSecret = AUTH_SECRET ?? randomBytes(32).toString('hex'),
  ticketSigningSecret = TICKET_SIGNING_SECRET,
  ticketTokenSigner = createTicketTokenSigner(ticketSigningSecret, { now, authSecret }),
} = {}) {
  const eventService = createEventService({ repository });
  const bookingService = createBookingService({ repository, paymentGateway, now, ticketTokenSigner });
  const checkInService = createCheckInService({ repository, ticketTokenSigner, now });
  const waitlistService = createWaitlistService({ repository, now });
  const authService = createAuthService({ repository, authSecret });
  const router = registerApiRoutes(new Router(), {
    eventService,
    bookingService,
    checkInService,
    waitlistService,
    authService,
    authSecret,
    now,
    repository,
    trustedProxyIps,
  });
  return createAppServer({ router });
}

// The real server keeps its data in a SQLite file, so it survives a restart.
export function startServer(port = PORT, databasePath = DATABASE_PATH, { now, maintenanceIntervalMs = 60_000 } = {}) {
  const authSecret = AUTH_SECRET ?? randomBytes(32).toString('hex');
  const ticketTokenSigner = createTicketTokenSigner(TICKET_SIGNING_SECRET, { now, authSecret });
  const repository = createSqliteRepository({ path: databasePath });
  const paymentGateway = createMockPaymentGateway();
  const server = createTicketingServer({ repository, paymentGateway, now, authSecret, ticketTokenSigner });
  const bookingService = createBookingService({ repository, paymentGateway, now });
  const maintenance = createMaintenanceJob({ bookingService, now: now ?? (() => new Date()) });
  const maintenanceTimer = setInterval(() => {
    maintenance.run().catch((error) => console.error('Booking expiry maintenance failed:', error));
  }, maintenanceIntervalMs);
  maintenanceTimer.unref();
  server.on('close', () => repository.close());
  server.listen(port, () => {
    console.log(`Event ticketing server listening on port ${port}`);
    console.log(`Data is stored in ${databasePath}`);
    if (!AUTH_SECRET) console.log('AUTH_SECRET is not set: logins end when the server restarts.');
  });

  const shutDown = () => {
    clearInterval(maintenanceTimer);
    server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutDown);
  process.once('SIGTERM', shutDown);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}

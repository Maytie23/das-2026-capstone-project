export function createMaintenanceJob({ bookingService, now }) {
  let running = false;
  return {
    async run() {
      if (running) return [];
      running = true;
      try {
        const expiredBookings = await bookingService.expirePendingBookings(now());
        await bookingService.expireWaitlistOffers(now());
        return expiredBookings;
      } finally {
        running = false;
      }
    },
  };
}

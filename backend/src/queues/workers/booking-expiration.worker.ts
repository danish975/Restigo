import { Worker, Job } from 'bullmq';
import { bookingService } from '../../modules/booking/booking.service';
import { getQueueConnection } from '../../config/bull';
import { logger } from '../../core/utils/logger';

/**
 * Processes the 'booking-expiration' queue:
 * - 'expire-hold': delayed job per booking. It re-reads the booking and only expires a hold
 *   that is still held and past holdExpiresAt — never a confirmed booking (plan §12.1).
 * - 'cleanup-expired-holds': recurring sweep that catches holds whose job was lost.
 */
export const startBookingExpirationWorker = (): Worker => {
  const worker = new Worker(
    'booking-expiration',
    async (job: Job) => {
      if (job.name === 'cleanup-expired-holds') {
        return { status: 'swept', expired: await bookingService.expireStaleHolds() };
      }
      const { bookingId } = job.data as { bookingId?: string };
      if (!bookingId) return { status: 'skipped', reason: 'missing_booking_id' };
      const expired = await bookingService.expireBooking(bookingId);
      return expired ? { status: 'expired' } : { status: 'skipped', reason: 'not_due_or_not_held' };
    },
    { connection: getQueueConnection(), concurrency: 10 }
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Booking expiration job failed');
  });
  return worker;
};

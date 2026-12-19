import type { Worker } from 'bullmq';
import { initializeQueues, closeQueues } from '../config/bull';
import { isRedisAvailable } from '../config/redis';
import { startBookingExpirationWorker } from './workers/booking-expiration.worker';
import { startReconciliationWorker } from './workers/reconciliation.worker';
import { startNotificationWorker } from './workers/notification.worker';
import { runMaintenanceTick } from './maintenance';
import { logger } from '../core/utils/logger';
import env from '../config/environment';

export interface BackgroundHandle {
  stop(): Promise<void>;
}

/**
 * Starts queues and (optionally) workers.
 *  - Redis available: queues always (the API enqueues delayed expiry jobs); BullMQ workers
 *    only when `runWorkers` is true.
 *  - Redis unavailable: when `runWorkers` is true, an in-process timer runs the same
 *    maintenance tasks, so holds still expire and payments still reconcile.
 */
export const startBackgroundProcessing = async (runWorkers: boolean): Promise<BackgroundHandle> => {
  const workers: Worker[] = [];
  let timer: NodeJS.Timeout | null = null;

  if (isRedisAvailable()) {
    await initializeQueues();
    if (runWorkers) {
      workers.push(startBookingExpirationWorker(), startReconciliationWorker(), startNotificationWorker());
      logger.info('BullMQ workers started');
    }
  } else if (runWorkers) {
    logger.warn(`Redis unavailable: running maintenance in-process every ${env.MAINTENANCE_INTERVAL_MS}ms`);
    timer = setInterval(() => {
      runMaintenanceTick().catch((error) => logger.error({ err: error }, 'Maintenance tick failed'));
    }, env.MAINTENANCE_INTERVAL_MS);
  }

  return {
    stop: async () => {
      if (timer) clearInterval(timer);
      await Promise.all(workers.map((w) => w.close()));
      await closeQueues();
    },
  };
};

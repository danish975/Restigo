import { bookingService } from '../modules/booking/booking.service';
import { paymentService } from '../modules/payment/payment.service';
import { refundService } from '../modules/payment/refund.service';
import { reprocessPendingWebhooks } from '../modules/payment/payment.webhook';
import { logger } from '../core/utils/logger';

/**
 * Periodic safety nets (plan §12). The booking and payment paths are correct without them;
 * these repair state after lost webhooks, closed browsers, crashed requests or provider errors.
 */
export const maintenanceTasks = {
  'cleanup-expired-holds': () => bookingService.expireStaleHolds(),
  'reconcile-payments': () => paymentService.reconcilePending(),
  'reconcile-refunds': () => refundService.reconcile(),
  'reprocess-webhooks': () => reprocessPendingWebhooks(),
} as const;

export type MaintenanceTask = keyof typeof maintenanceTasks;

export const runMaintenanceTask = async (name: string): Promise<number> => {
  const task = maintenanceTasks[name as MaintenanceTask];
  if (!task) throw new Error(`Unknown maintenance task: ${name}`);
  return task();
};

/** Runs every task once; used by the in-process fallback when Redis is unavailable. */
export const runMaintenanceTick = async (): Promise<void> => {
  for (const name of Object.keys(maintenanceTasks)) {
    try {
      await runMaintenanceTask(name);
    } catch (error) {
      logger.error({ err: error, task: name }, 'Maintenance task failed');
    }
  }
};

import { Queue } from 'bullmq';
import { logger } from '../core/utils/logger';
import { isRedisAvailable } from './redis';
import env from './environment';

const redisConnection = {
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: null,
};

/**
 * Queues (plan §12). Redis is a job transport, not a source of truth: every job re-reads
 * the database before acting, and the same work runs from an in-process timer when
 * Redis is unavailable.
 *
 *  booking-expiration      'expire-hold' (delayed, per booking) + 'cleanup-expired-holds' sweep
 *  payment-reconciliation  'reconcile-payments', 'reconcile-refunds', 'reprocess-webhooks'
 *  notifications           booking/refund messages (delivery provider not wired yet)
 */
let bookingExpirationQueue: Queue | null = null;
let notificationQueue: Queue | null = null;
let paymentReconciliationQueue: Queue | null = null;

export const RECURRING_JOBS: Array<{ queue: 'booking-expiration' | 'payment-reconciliation'; name: string; everyMs: number }> = [
  { queue: 'booking-expiration', name: 'cleanup-expired-holds', everyMs: 60_000 },
  { queue: 'payment-reconciliation', name: 'reconcile-payments', everyMs: 2 * 60_000 },
  { queue: 'payment-reconciliation', name: 'reconcile-refunds', everyMs: 5 * 60_000 },
  { queue: 'payment-reconciliation', name: 'reprocess-webhooks', everyMs: 2 * 60_000 },
];

const createQueues = () => {
  bookingExpirationQueue = new Queue('booking-expiration', {
    connection: redisConnection,
    defaultJobOptions: {
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 5000 },
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  });

  notificationQueue = new Queue('notifications', {
    connection: redisConnection,
    defaultJobOptions: {
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 2000 },
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    },
  });

  paymentReconciliationQueue = new Queue('payment-reconciliation', {
    connection: redisConnection,
    defaultJobOptions: {
      removeOnComplete: { count: 200 },
      removeOnFail: { count: 1000 },
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    },
  });
};

export const initializeQueues = async (): Promise<void> => {
  if (!isRedisAvailable()) {
    logger.warn('BullMQ queues not initialized (Redis unavailable)');
    return;
  }

  try {
    createQueues();
    const queues = { 'booking-expiration': bookingExpirationQueue!, 'payment-reconciliation': paymentReconciliationQueue! };
    for (const job of RECURRING_JOBS) {
      await queues[job.queue].add(job.name, {}, { repeat: { every: job.everyMs }, jobId: `recurring:${job.name}` });
    }
    logger.info('BullMQ queues initialized with recurring jobs');
  } catch (error) {
    logger.error({ err: error }, 'Failed to initialize BullMQ queues');
  }
};

export const closeQueues = async (): Promise<void> => {
  await Promise.all(
    [bookingExpirationQueue, notificationQueue, paymentReconciliationQueue].map((q) => q?.close())
  );
};

export const getQueueConnection = () => redisConnection;
export { bookingExpirationQueue, notificationQueue, paymentReconciliationQueue };

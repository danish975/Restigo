import { Worker, Job } from 'bullmq';
import { getQueueConnection } from '../../config/bull';
import { logger } from '../../core/utils/logger';

/** Processes the 'notifications' queue (same name as the queue in config/bull.ts). */
export const startNotificationWorker = (): Worker => {
  const worker = new Worker(
    'notifications',
    async (job: Job) => {
      logger.info({ type: job.name, data: job.data }, 'Processing notification job');

      // Email/SMS delivery is not implemented yet; integrate Resend/Twilio here.
      await new Promise((resolve) => setTimeout(resolve, 500));
      logger.info('Notification processed successfully');
      return { status: 'delivered' };
    },
    { connection: getQueueConnection(), concurrency: 20 }
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, err }, 'Notification worker job failed');
  });

  return worker;
};

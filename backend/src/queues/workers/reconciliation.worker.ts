import { Worker, Job } from 'bullmq';
import { getQueueConnection } from '../../config/bull';
import { runMaintenanceTask } from '../maintenance';
import { logger } from '../../core/utils/logger';

/** Processes 'payment-reconciliation': payment, refund and stored-webhook reconciliation. */
export const startReconciliationWorker = (): Worker => {
  const worker = new Worker(
    'payment-reconciliation',
    async (job: Job) => ({ task: job.name, changed: await runMaintenanceTask(job.name) }),
    { connection: getQueueConnection(), concurrency: 1 } // one at a time: these scan shared state
  );

  worker.on('failed', (job, err) => {
    logger.error({ jobId: job?.id, task: job?.name, err }, 'Reconciliation job failed');
  });
  return worker;
};

/**
 * Standalone background worker process (plan §12, §16: "separate Render worker process").
 * Run with `npm run worker` and set RUN_WORKERS=false on the API service.
 */
import { connectDatabase, disconnectDatabase } from './lib/prisma';
import { connectRedis, getRedisClient } from './config/redis';
import { assertMigrationsApplied } from './lib/migration-check';
import { startBackgroundProcessing } from './queues';
import { logger } from './core/utils/logger';

(async () => {
  try {
    await connectDatabase();
    await assertMigrationsApplied();
    await connectRedis();
    const background = await startBackgroundProcessing(true);
    logger.info('RESTIGO worker running');

    const shutdown = async (signal: string) => {
      logger.info(`${signal} received. Stopping worker...`);
      setTimeout(() => process.exit(1), 30000).unref();
      await background.stop(); // finishes in-flight jobs before closing
      await disconnectDatabase();
      await getRedisClient()?.quit();
      process.exit(0);
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    logger.error({ err: error }, 'Worker failed to start');
    process.exit(1);
  }
})();

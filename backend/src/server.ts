import http from 'http';
import app from './app';
import { connectDatabase, disconnectDatabase } from './lib/prisma';
import { initializeSocketIO } from './config/socket';
import { connectRedis, getRedisClient } from './config/redis';
import { getPaymentGateway } from './config/razorpay';
import { assertMigrationsApplied } from './lib/migration-check';
import { startBackgroundProcessing, BackgroundHandle } from './queues';
import { logger } from './core/utils/logger';
import env from './config/environment';

const startServer = async (): Promise<void> => {
  let background: BackgroundHandle | null = null;
  try {
    if (env.isProduction && env.ENABLE_PAYMENT_SIMULATION) {
      logger.warn('ENABLE_PAYMENT_SIMULATION is on in production: anyone can confirm bookings without paying');
    }
    if (!getPaymentGateway()) {
      logger.warn(env.ENABLE_PAYMENT_SIMULATION
        ? 'Razorpay keys not set: payments run in simulation mode'
        : 'Razorpay keys not set and simulation is off: checkout will return 503');
    }

    await connectDatabase();
    await assertMigrationsApplied();

    const redisConnected = await connectRedis();
    if (!redisConnected) logger.warn('Continuing without Redis: caching and queues disabled, in-process fallbacks active');

    const server = http.createServer(app);
    initializeSocketIO(server);

    background = await startBackgroundProcessing(env.RUN_WORKERS);

    server.listen(env.PORT, () => {
      logger.info(`RESTIGO API listening on port ${env.PORT} (${env.NODE_ENV})`);
      logger.info(`Health check: http://localhost:${env.PORT}/health`);
    });

    let shuttingDown = false;
    const gracefulShutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`${signal} received. Shutting down...`);
      setTimeout(() => {
        logger.error('Forced shutdown after timeout');
        process.exit(1);
      }, 30000).unref();

      server.close(async () => {
        try {
          await background?.stop();
          await disconnectDatabase();
          await getRedisClient()?.quit();
          logger.info('Shutdown complete');
          process.exit(0);
        } catch (error) {
          logger.error({ err: error }, 'Error during shutdown');
          process.exit(1);
        }
      });
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    process.on('unhandledRejection', (reason: unknown) => {
      logger.error({ err: reason }, 'Unhandled rejection');
      gracefulShutdown('unhandledRejection');
    });
    process.on('uncaughtException', (error: Error) => {
      logger.error({ err: error }, 'Uncaught exception');
      gracefulShutdown('uncaughtException');
    });
  } catch (error) {
    logger.error({ err: error }, 'Failed to start server');
    await background?.stop().catch(() => undefined);
    process.exit(1);
  }
};

startServer();

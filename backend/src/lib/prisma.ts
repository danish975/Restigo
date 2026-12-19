import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../generated/prisma/client';
import env from '../config/environment';

/**
 * The single Prisma Client for this process (each client owns a connection pool).
 * Import `prisma` from here; never construct PrismaClient elsewhere.
 */
const adapter = new PrismaPg({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX });

export const prisma = new PrismaClient({
  adapter,
  log: env.isDevelopment ? [{ emit: 'stdout', level: 'warn' }] : [],
});

export type Tx = Prisma.TransactionClient;
export { Prisma };

export const connectDatabase = async (): Promise<void> => {
  await prisma.$queryRaw`SELECT 1`;
};

export const disconnectDatabase = async (): Promise<void> => {
  await prisma.$disconnect();
};

export default prisma;

import { prisma, Prisma, Tx } from '../../lib/prisma';
import { ConflictError } from '../errors';

const pgCode = (error: unknown): string | undefined => {
  const e = error as any;
  return e?.meta?.driverAdapterError?.cause?.originalCode
    ?? e?.cause?.originalCode
    ?? e?.meta?.code
    ?? e?.code;
};

const message = (error: unknown): string => String((error as any)?.message ?? '');

/** True when PostgreSQL rejected a write because of an EXCLUDE constraint (SQLSTATE 23P01). */
export const isExclusionViolation = (error: unknown): boolean =>
  pgCode(error) === '23P01' || /exclusion constraint|23P01/i.test(message(error));

/** True for errors that are safe to retry: serialization failures, deadlocks, write conflicts. */
export const isRetryableTransactionError = (error: unknown): boolean => {
  const code = pgCode(error);
  return code === 'P2034' || code === '40001' || code === '40P01' || /deadlock detected|could not serialize/i.test(message(error));
};

/** True for unique-constraint violations (Prisma P2002 / SQLSTATE 23505). */
export const isUniqueViolation = (error: unknown): boolean =>
  (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') || pgCode(error) === '23505';

/**
 * Runs `fn` in a short PostgreSQL transaction (plan §6.3), retrying on deadlocks and
 * serialization failures. `fn` must be safe to re-run. Never make external network calls
 * (Razorpay, email, ML) inside `fn`.
 */
export const runInTransaction = async <T>(
  fn: (tx: Tx) => Promise<T>,
  opts: { isolationLevel?: Prisma.TransactionIsolationLevel; retries?: number } = {}
): Promise<T> => {
  const retries = opts.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: opts.isolationLevel ?? Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 10_000,
        timeout: 15_000,
      });
    } catch (error) {
      if (isRetryableTransactionError(error)) {
        if (attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt + Math.random() * 20));
          continue;
        }
        throw new ConflictError('This resource is being updated by another request. Please try again.');
      }
      throw error;
    }
  }
};

import type { PaymentStatus } from '../../generated/prisma/client';

/**
 * Payment status, kept separate from booking status (plan §6.2). Transitions are monotonic: a
 * status may only move to a higher rank, so duplicate or out-of-order webhooks can never
 * regress state (plan §7.2).
 */
export const PAYMENT_STATUS_RANK: Record<PaymentStatus, number> = {
  created: 0,
  failed: 1, // an attempt failed; the order can still be paid by a later attempt
  authorized: 2,
  captured: 3,
  partially_refunded: 4,
  refunded: 5,
};

/** Statuses lower than `status` — use as an `in` filter for a monotonic update. */
export const statusesBelow = (status: PaymentStatus): PaymentStatus[] =>
  (Object.keys(PAYMENT_STATUS_RANK) as PaymentStatus[]).filter((s) => PAYMENT_STATUS_RANK[s] < PAYMENT_STATUS_RANK[status]);

/**
 * Money helpers. All stored INR amounts are integer paise (plan §5.2, §8.1);
 * never store floating-point rupees in booking, payment or refund records.
 */

/** Converts a rupee catalog price (e.g. 999.5) to integer paise (99950). */
export const rupeesToPaise = (rupees: number): number => {
  if (!Number.isFinite(rupees) || rupees < 0) throw new Error(`Invalid rupee amount: ${rupees}`);
  return Math.round(rupees * 100);
};

/** `amountPaise` × basis points / 10000, rounded half-up to whole paise. 1800 bps = 18%. */
export const applyBps = (amountPaise: number, bps: number): number => {
  if (!Number.isInteger(amountPaise)) throw new Error(`Paise amount must be an integer: ${amountPaise}`);
  return Math.round((amountPaise * bps) / 10000);
};

export const isPaise = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

import { prisma } from '../../lib/prisma';
import type { Payment, Refund, RefundReason } from '../../generated/prisma/client';
import { statusesBelow } from './payment-status';
import { getPaymentGateway, GatewayRefund } from '../../config/razorpay';
import { audit, AuditActor } from '../audit/audit.service';
import { sendUserNotification } from '../../config/socket';
import { isUniqueViolation } from '../../core/utils/transaction';
import { isUuid } from '../../core/utils/validators';
import { logger } from '../../core/utils/logger';

const MAX_REFUND_ATTEMPTS = 5;

/**
 * Refunds are separate records (plan §7.4). The record is written *before* the provider call,
 * so a crash mid-request leaves a 'requested' row that reconciliation retries; the unique
 * idempotency key means one refund per purpose, never two.
 */
export class RefundService {
  async initiate(input: {
    payment: Payment;
    amountPaise: number;
    reason: RefundReason;
    idempotencyKey: string;
    note?: string;
    actor?: AuditActor | null;
  }): Promise<Refund | null> {
    const { payment } = input;
    const requested = await prisma.refund.aggregate({
      where: { paymentId: payment.id, status: { not: 'failed' } },
      _sum: { amountPaise: true },
    });
    const refundable = payment.amountPaise - (requested._sum.amountPaise ?? 0);
    const amountPaise = Math.min(Math.floor(input.amountPaise), refundable);
    if (amountPaise <= 0) return null;

    let refund: Refund;
    try {
      refund = await prisma.refund.create({
        data: {
          paymentId: payment.id,
          bookingId: payment.bookingId,
          userId: payment.userId,
          amountPaise,
          currency: payment.currency,
          reason: input.reason,
          note: input.note?.slice(0, 500),
          status: 'requested',
          idempotencyKey: input.idempotencyKey,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) return prisma.refund.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      throw error;
    }

    await audit(input.actor ?? null, 'refund.initiate', 'refund', refund.id, {
      paymentId: payment.id, bookingId: payment.bookingId, amountPaise, reason: input.reason,
    });
    return this.submit(refund);
  }

  /** Sends a requested/failed refund to the provider. Never throws for provider errors. */
  async submit(refund: Refund): Promise<Refund> {
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });

    if (payment.provider === 'simulated') return this.markProcessed(refund.id, `rfnd_sim_${refund.id}`);

    const gateway = getPaymentGateway();
    if (!gateway || !payment.providerPaymentId) {
      return this.markAttemptFailed(refund, !gateway ? 'Payment gateway not configured' : 'Payment has no provider payment id');
    }

    try {
      // After a failed attempt the provider may still have created the refund (e.g. a timeout
      // after success). Adopt it instead of refunding twice.
      let providerRefund: GatewayRefund | undefined;
      if (refund.attempts > 0) {
        providerRefund = (await gateway.listRefunds(payment.providerPaymentId)).find((r) => r.notes?.refundId === refund.id);
      }
      providerRefund ??= await gateway.refund(payment.providerPaymentId, refund.amountPaise, {
        refundId: refund.id, bookingId: refund.bookingId, reason: refund.reason,
      });
      return this.applyProviderRefund(refund.id, providerRefund);
    } catch (error) {
      const message = (error as any)?.error?.description || (error as Error)?.message || 'Unknown provider error';
      logger.error({ err: error, refundId: refund.id }, 'Provider refund request failed');
      return this.markAttemptFailed(refund, message);
    }
  }

  /** Applies a provider refund state (API response, webhook, or reconciliation). */
  async applyProviderRefund(refundId: string, providerRefund: GatewayRefund): Promise<Refund> {
    if (providerRefund.status === 'processed') return this.markProcessed(refundId, providerRefund.id);
    await prisma.refund.updateMany({
      where: { id: refundId, status: { not: 'processed' } },
      data: providerRefund.status === 'failed'
        ? { status: 'failed', providerRefundId: providerRefund.id, lastError: 'Provider reported refund failed', attempts: { increment: 1 } }
        : { status: 'pending', providerRefundId: providerRefund.id, attempts: { increment: 1 } },
    });
    return prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  }

  async findForProviderRefund(entity: GatewayRefund): Promise<Refund | null> {
    return prisma.refund.findFirst({
      where: {
        OR: [
          { providerRefundId: entity.id },
          ...(isUuid(entity.notes?.refundId) ? [{ id: entity.notes.refundId }] : []),
        ],
      },
    });
  }

  private async markProcessed(refundId: string, providerRefundId: string): Promise<Refund> {
    // The status flip and the payment increment commit together, and only once.
    const processed = await prisma.$transaction(async (tx) => {
      const flipped = await tx.refund.updateMany({
        where: { id: refundId, status: { not: 'processed' } },
        data: { status: 'processed', providerRefundId, processedAt: new Date(), attempts: { increment: 1 } },
      });
      if (flipped.count === 0) return null;
      const refund = await tx.refund.findUniqueOrThrow({ where: { id: refundId } });
      const payment = await tx.payment.update({
        where: { id: refund.paymentId },
        data: { refundedPaise: { increment: refund.amountPaise } },
      });
      const next = payment.refundedPaise >= payment.amountPaise ? 'refunded' : 'partially_refunded';
      await tx.payment.updateMany({ where: { id: payment.id, status: { in: statusesBelow(next) } }, data: { status: next } });
      return refund;
    });
    if (!processed) return prisma.refund.findUniqueOrThrow({ where: { id: refundId } });

    await audit(null, 'refund.processed', 'refund', processed.id, { amountPaise: processed.amountPaise, providerRefundId });
    await sendUserNotification(processed.userId, {
      type: 'refund_processed',
      title: 'Refund processed',
      message: `₹${(processed.amountPaise / 100).toFixed(2)} has been refunded to your original payment method.`,
      data: { bookingId: processed.bookingId, refundId: processed.id },
    });
    logger.info({ refundId: processed.id, amountPaise: processed.amountPaise }, 'Refund processed');
    return processed;
  }

  private async markAttemptFailed(refund: Refund, message: string): Promise<Refund> {
    await prisma.refund.updateMany({
      where: { id: refund.id, status: { not: 'processed' } },
      data: { status: 'failed', lastError: message.slice(0, 1000), attempts: { increment: 1 } },
    });
    const updated = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    if (updated.status === 'failed' && updated.attempts >= MAX_REFUND_ATTEMPTS) {
      logger.error({ refundId: refund.id, attempts: updated.attempts, message }, 'ALERT: refund failed permanently; needs manual action');
    }
    return updated;
  }

  /** Retries stuck/failed refunds and polls pending ones (plan §12 refund-reconciliation). */
  async reconcile(): Promise<number> {
    const staleBefore = new Date(Date.now() - 60_000);
    const candidates = await prisma.refund.findMany({
      where: {
        OR: [
          { status: 'requested', createdAt: { lte: staleBefore } },
          { status: 'failed', attempts: { lt: MAX_REFUND_ATTEMPTS } },
          { status: 'pending', providerRefundId: { not: null } },
        ],
      },
      take: 100,
    });

    let changed = 0;
    for (const refund of candidates) {
      try {
        let after: Refund;
        if (refund.status === 'pending') {
          const payment = await prisma.payment.findUnique({ where: { id: refund.paymentId } });
          const gateway = getPaymentGateway();
          if (!gateway || !payment?.providerPaymentId) continue;
          after = await this.applyProviderRefund(refund.id, await gateway.fetchRefund(payment.providerPaymentId, refund.providerRefundId!));
        } else {
          after = await this.submit(refund);
        }
        if (after.status !== refund.status) changed++;
      } catch (error) {
        logger.error({ err: error, refundId: refund.id }, 'Refund reconciliation failed');
      }
    }
    return changed;
  }
}

export const refundService = new RefundService();

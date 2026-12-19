import { v4 as uuidv4 } from 'uuid';
import { prisma } from '../../lib/prisma';
import type { Payment, PaymentProvider } from '../../generated/prisma/client';
import { statusesBelow } from './payment-status';
import { bookingService, SettleOutcome } from '../booking/booking.service';
import { HOLD_STATUSES } from '../inventory/availability.service';
import { refundService } from './refund.service';
import { getPaymentGateway, verifyCheckoutSignature, GatewayPayment } from '../../config/razorpay';
import { audit } from '../audit/audit.service';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors';
import { isUniqueViolation } from '../../core/utils/transaction';
import { isUuid } from '../../core/utils/validators';
import { logger } from '../../core/utils/logger';
import env from '../../config/environment';
import { StatusCodes } from 'http-status-codes';

export interface OrderResponse {
  paymentId: string;
  provider: PaymentProvider;
  orderId: string;
  amountPaise: number;
  currency: string;
  keyId: string | null;
  bookingId: string;
  bookingCode: string;
  holdExpiresAt: Date | null;
}

export interface CaptureResult {
  outcome: SettleOutcome | 'mismatch' | 'unknown_order' | 'failed' | 'authorized' | 'ignored';
  paymentId: string | null;
  paymentStatus?: string;
  bookingStatus?: string;
}

const RECONCILE_MIN_AGE_MS = 2 * 60_000;
const RECONCILE_MAX_AGE_MS = 3 * 24 * 60 * 60_000;

const notConfigured = () =>
  new AppError('Online payments are not configured', StatusCodes.SERVICE_UNAVAILABLE, 'PAYMENT_PROVIDER_NOT_CONFIGURED');

export class PaymentService {
  /**
   * Creates (or reuses) the provider order for a held booking (plan §6.1 step 5, §7.2). The hold
   * is already committed; the Razorpay call happens outside any database transaction.
   */
  async createOrder(bookingId: string, userId: string, clientKey?: string): Promise<OrderResponse> {
    if (!isUuid(bookingId)) throw new NotFoundError('Active booking hold');
    const booking = await prisma.booking.findFirst({ where: { id: bookingId, userId, status: { in: HOLD_STATUSES } } });
    if (!booking) throw new NotFoundError('Active booking hold');
    if (!booking.holdExpiresAt || booking.holdExpiresAt <= new Date()) {
      throw new BadRequestError('This hold has expired. Please select your slot again.');
    }

    const gateway = getPaymentGateway();
    const provider: PaymentProvider = gateway ? 'razorpay' : 'simulated';
    if (!gateway && !env.ENABLE_PAYMENT_SIMULATION) throw notConfigured();

    // Reuse an open order for the same amount, so retries don't create duplicate orders
    const open = await prisma.payment.findFirst({
      where: { bookingId: booking.id, provider, amountPaise: booking.totalPaise, currency: booking.currency, status: { in: ['created', 'failed'] } },
      orderBy: { createdAt: 'desc' },
    });
    const payment = open ?? (await this.newPayment(booking, provider, clientKey));

    await prisma.booking.updateMany({ where: { id: booking.id, status: 'held' }, data: { status: 'pending_payment' } });

    return {
      paymentId: payment.id,
      provider,
      orderId: payment.providerOrderId,
      amountPaise: payment.amountPaise,
      currency: payment.currency,
      keyId: gateway?.keyId ?? null,
      bookingId: booking.id,
      bookingCode: booking.bookingCode,
      holdExpiresAt: booking.holdExpiresAt,
    };
  }

  private async newPayment(
    booking: { id: string; userId: string; bookingCode: string; totalPaise: number; currency: string },
    provider: PaymentProvider,
    clientKey?: string
  ): Promise<Payment> {
    const idempotencyKey = `order:${booking.id}:${clientKey ?? uuidv4()}`;
    if (clientKey) {
      const existing = await prisma.payment.findUnique({ where: { idempotencyKey } });
      if (existing) return existing;
    }

    const gateway = getPaymentGateway();
    const order = gateway
      ? await gateway.createOrder({
        amountPaise: booking.totalPaise, currency: booking.currency, receipt: booking.bookingCode,
        notes: { bookingId: booking.id, bookingCode: booking.bookingCode },
      })
      : { id: `order_sim_${uuidv4().replace(/-/g, '').slice(0, 14)}`, amountPaise: booking.totalPaise, currency: booking.currency };

    if (order.amountPaise !== booking.totalPaise || order.currency !== booking.currency) {
      throw new AppError('Payment provider returned an unexpected order amount', StatusCodes.BAD_GATEWAY, 'PAYMENT_ORDER_MISMATCH');
    }

    try {
      return await prisma.payment.create({
        data: {
          bookingId: booking.id, userId: booking.userId, provider, providerOrderId: order.id,
          amountPaise: booking.totalPaise, currency: booking.currency, status: 'created', idempotencyKey,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await prisma.payment.findUnique({ where: { idempotencyKey } });
        if (raced) return raced;
      }
      throw error;
    }
  }

  /**
   * Verifies the Razorpay Checkout response (plan §7.2): the HMAC proves the browser didn't
   * invent the ids, then the payment is fetched from Razorpay so amount, currency, order and
   * status come from the provider, not the client.
   */
  async verifyCheckout(userId: string, input: { orderId: string; paymentId: string; signature: string }): Promise<CaptureResult> {
    const payment = await prisma.payment.findFirst({ where: { providerOrderId: input.orderId, userId, provider: 'razorpay' } });
    if (!payment) throw new NotFoundError('Payment');

    if (!verifyCheckoutSignature(input.orderId, input.paymentId, input.signature)) {
      await audit({ userId }, 'payment.signature_rejected', 'payment', payment.id, { orderId: input.orderId });
      throw new BadRequestError('Payment signature verification failed');
    }

    const gateway = getPaymentGateway();
    if (!gateway) throw notConfigured();

    let providerPayment = await gateway.fetchPayment(input.paymentId);
    if (providerPayment.orderId !== input.orderId) throw new BadRequestError('Payment does not belong to this order');
    if (providerPayment.status === 'authorized') {
      providerPayment = await gateway.capturePayment(providerPayment.id, payment.amountPaise, payment.currency);
    }
    return this.applyProviderPayment(providerPayment, 'checkout');
  }

  /** Routes an authoritative provider payment state to the right handler. */
  async applyProviderPayment(providerPayment: GatewayPayment, source: string): Promise<CaptureResult> {
    switch (providerPayment.status) {
      case 'captured':
        return this.recordCapture(providerPayment, source);
      case 'failed': {
        const payment = await this.recordFailure(providerPayment);
        return { outcome: 'failed', paymentId: payment?.id ?? null, paymentStatus: payment?.status };
      }
      case 'authorized': {
        await prisma.payment.updateMany({
          where: { providerOrderId: providerPayment.orderId, status: { in: statusesBelow('authorized') } },
          data: { status: 'authorized', providerPaymentId: providerPayment.id },
        });
        const payment = await prisma.payment.findUnique({ where: { providerOrderId: providerPayment.orderId } });
        return { outcome: 'authorized', paymentId: payment?.id ?? null, paymentStatus: payment?.status };
      }
      default: {
        // 'created', or 'refunded' outside our refund flow: never confirm a booking from these
        logger.warn({ providerPayment, source }, 'Ignoring provider payment state');
        const payment = await prisma.payment.findUnique({ where: { providerOrderId: providerPayment.orderId } });
        return { outcome: 'ignored', paymentId: payment?.id ?? null, paymentStatus: payment?.status };
      }
    }
  }

  /**
   * Records a captured payment exactly once and settles its booking. Idempotent: duplicate
   * webhooks, the checkout callback and reconciliation can all call this for one payment.
   */
  async recordCapture(providerPayment: GatewayPayment, source: string): Promise<CaptureResult> {
    const payment = await prisma.payment.findUnique({ where: { providerOrderId: providerPayment.orderId } });
    if (!payment) {
      logger.warn({ orderId: providerPayment.orderId, source }, 'Captured payment for an unknown order');
      return { outcome: 'unknown_order', paymentId: null };
    }

    if (providerPayment.amountPaise !== payment.amountPaise || providerPayment.currency !== payment.currency) {
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          mismatchReason: 'Provider amount/currency differs from the booking quote',
          mismatchDetectedAt: new Date(),
          providerAmountPaise: providerPayment.amountPaise,
          providerCurrency: providerPayment.currency.slice(0, 3),
        },
      });
      await audit(null, 'payment.amount_mismatch', 'payment', payment.id, { source, providerPayment });
      logger.error({ paymentId: payment.id, providerPayment }, 'ALERT: payment amount mismatch; booking not confirmed');
      return { outcome: 'mismatch', paymentId: payment.id, paymentStatus: payment.status };
    }

    const captured = await prisma.payment.updateMany({
      where: { id: payment.id, status: { in: statusesBelow('captured') } },
      data: {
        status: 'captured', providerPaymentId: providerPayment.id, method: providerPayment.method?.slice(0, 40),
        capturedAt: new Date(), failureReason: null,
      },
    });
    if (captured.count > 0) {
      await audit(null, 'payment.captured', 'payment', payment.id, { source, providerPaymentId: providerPayment.id });
    }
    const current = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });

    const { outcome, booking } = await bookingService.settlePaidBooking(current);
    if (outcome === 'refund_required') {
      await refundService.initiate({
        payment: current,
        amountPaise: current.amountPaise,
        reason: 'late_payment_unavailable',
        idempotencyKey: `unbookable:${current.id}`,
        note: `Payment captured but booking ${booking.bookingCode} could not be confirmed (status ${booking.status})`,
      });
    }
    const after = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    return { outcome, paymentId: after.id, paymentStatus: after.status, bookingStatus: booking.status };
  }

  /** A failed attempt: only a 'created' payment may move to 'failed' (never regress a capture). */
  async recordFailure(providerPayment: GatewayPayment): Promise<Payment | null> {
    await prisma.payment.updateMany({
      where: { providerOrderId: providerPayment.orderId, status: 'created' },
      data: { status: 'failed', failureReason: providerPayment.errorDescription ?? 'Payment failed' },
    });
    // The hold is kept so the customer can retry within the hold window (plan §6.4)
    return prisma.payment.findUnique({ where: { providerOrderId: providerPayment.orderId } });
  }

  /** Dev/demo only: completes a simulated order through the same capture path as Razorpay. */
  async simulateSuccess(userId: string, bookingId: string): Promise<CaptureResult> {
    const payment = await prisma.payment.findFirst({
      where: { bookingId, userId, provider: 'simulated', status: { in: ['created', 'failed'] } },
    });
    if (!payment) throw new NotFoundError('Pending simulated payment');
    return this.recordCapture({
      id: `pay_sim_${uuidv4().replace(/-/g, '').slice(0, 14)}`,
      orderId: payment.providerOrderId,
      amountPaise: payment.amountPaise,
      currency: payment.currency,
      status: 'captured',
      method: 'simulated',
    }, 'simulation');
  }

  /** Checks unresolved Razorpay payments against the provider (closed browser, lost webhooks). */
  async reconcilePending(): Promise<number> {
    const gateway = getPaymentGateway();
    if (!gateway) return 0;
    const now = Date.now();
    const pending = await prisma.payment.findMany({
      where: {
        provider: 'razorpay',
        status: { in: ['created', 'failed', 'authorized'] },
        createdAt: { lte: new Date(now - RECONCILE_MIN_AGE_MS), gte: new Date(now - RECONCILE_MAX_AGE_MS) },
      },
      take: 100,
    });

    let settled = 0;
    for (const payment of pending) {
      try {
        const attempts = await gateway.fetchOrderPayments(payment.providerOrderId);
        let winner = attempts.find((p) => p.status === 'captured') ?? attempts.find((p) => p.status === 'authorized');
        if (!winner) continue;
        if (winner.status === 'authorized') winner = await gateway.capturePayment(winner.id, payment.amountPaise, payment.currency);
        const result = await this.applyProviderPayment(winner, 'reconciliation');
        if (result.outcome !== 'mismatch') settled++;
      } catch (error) {
        logger.error({ err: error, paymentId: payment.id }, 'Payment reconciliation failed');
      }
    }
    if (settled > 0) logger.info({ settled }, 'Reconciled pending payments');
    return settled;
  }
}

export const paymentService = new PaymentService();

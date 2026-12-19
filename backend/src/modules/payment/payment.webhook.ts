import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { StatusCodes } from 'http-status-codes';
import { prisma, Prisma } from '../../lib/prisma';
import { paymentService } from './payment.service';
import { refundService } from './refund.service';
import {
  getPaymentGateway, toGatewayPayment, toGatewayRefund, verifyWebhookSignature,
} from '../../config/razorpay';
import { logger } from '../../core/utils/logger';
import env from '../../config/environment';

/** Runs the business action for one verified Razorpay event. Must be idempotent. */
export const processRazorpayEvent = async (event: any): Promise<void> => {
  const paymentEntity = event?.payload?.payment?.entity;
  const refundEntity = event?.payload?.refund?.entity;

  switch (event?.event) {
    case 'payment.captured':
    case 'order.paid':
    case 'payment.failed':
      if (paymentEntity) await paymentService.applyProviderPayment(toGatewayPayment(paymentEntity), `webhook:${event.event}`);
      return;

    case 'payment.authorized': {
      if (!paymentEntity) return;
      let payment = toGatewayPayment(paymentEntity);
      const gateway = getPaymentGateway();
      // Accounts without auto-capture: capture now so a closed browser still completes the booking.
      if (gateway && payment.status === 'authorized') {
        payment = await gateway.capturePayment(payment.id, payment.amountPaise, payment.currency);
      }
      await paymentService.applyProviderPayment(payment, 'webhook:payment.authorized');
      return;
    }

    case 'refund.processed':
    case 'refund.failed':
    case 'refund.created': {
      if (!refundEntity) return;
      const providerRefund = toGatewayRefund(refundEntity);
      const refund = await refundService.findForProviderRefund(providerRefund);
      if (refund) await refundService.applyProviderRefund(refund.id, providerRefund);
      else logger.warn({ providerRefundId: providerRefund.id }, 'Webhook for a refund we did not initiate');
      return;
    }

    default:
      logger.debug({ event: event?.event }, 'Ignoring Razorpay webhook event');
  }
};

const markProcessed = (id: string) =>
  prisma.webhookEvent.update({ where: { id }, data: { processedAt: new Date(), attempts: { increment: 1 }, lastError: null } });

const markFailed = (id: string, error: unknown) =>
  prisma.webhookEvent.update({
    where: { id },
    data: { lastError: String((error as Error)?.message ?? error).slice(0, 1000), attempts: { increment: 1 } },
  });

/**
 * POST /payments/webhook — mounted behind express.raw so the exact bytes can be verified
 * (plan §7.3). Verified events are persisted, deduplicated by event id, then processed.
 * A processing error returns 500 so Razorpay retries; the stored event is also retried by
 * the maintenance job.
 */
export const razorpayWebhookHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    if (!env.RAZORPAY_WEBHOOK_SECRET) {
      logger.error('Razorpay webhook received but RAZORPAY_WEBHOOK_SECRET is not set');
      res.status(StatusCodes.SERVICE_UNAVAILABLE).json({ received: false });
      return;
    }

    const signature = req.headers['x-razorpay-signature'];
    if (!Buffer.isBuffer(req.body) || typeof signature !== 'string' || !verifyWebhookSignature(req.body, signature)) {
      logger.warn('Rejected Razorpay webhook with a missing or invalid signature');
      res.status(StatusCodes.BAD_REQUEST).json({ received: false });
      return;
    }

    let event: any;
    try {
      event = JSON.parse(req.body.toString('utf8'));
    } catch {
      res.status(StatusCodes.BAD_REQUEST).json({ received: false });
      return;
    }

    const headerId = req.headers['x-razorpay-event-id'];
    const eventId = typeof headerId === 'string' && headerId
      ? headerId
      : `sha256:${crypto.createHash('sha256').update(req.body).digest('hex')}`;

    // Upsert on the unique (provider, event_id) key: retries find the existing row
    const record = await prisma.webhookEvent.upsert({
      where: { provider_eventId: { provider: 'razorpay', eventId } },
      create: { provider: 'razorpay', eventId, eventType: String(event.event ?? 'unknown').slice(0, 100), payload: event as Prisma.InputJsonValue },
      update: {},
    });
    if (record.processedAt) {
      res.status(StatusCodes.OK).json({ received: true, duplicate: true });
      return;
    }

    try {
      await processRazorpayEvent(event);
      await markProcessed(record.id);
      res.status(StatusCodes.OK).json({ received: true });
    } catch (error) {
      await markFailed(record.id, error);
      logger.error({ err: error, eventId, type: event.event }, 'Razorpay webhook processing failed');
      res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({ received: false });
    }
  } catch (error) {
    next(error);
  }
};

/** Re-runs stored events that never finished processing (maintenance job). */
export const reprocessPendingWebhooks = async (): Promise<number> => {
  const pending = await prisma.webhookEvent.findMany({
    where: { processedAt: null, receivedAt: { lte: new Date(Date.now() - 60_000) }, attempts: { lt: 10 } },
    take: 50,
  });

  let processed = 0;
  for (const record of pending) {
    try {
      await processRazorpayEvent(record.payload);
      await markProcessed(record.id);
      processed++;
    } catch (error) {
      await markFailed(record.id, error);
      logger.error({ err: error, eventId: record.eventId }, 'Webhook reprocessing failed');
    }
  }
  return processed;
};

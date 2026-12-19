import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, authorize } from '../../core/middleware/auth';
import { validate } from '../../core/middleware/validate';
import { prisma } from '../../lib/prisma';
import { toPaymentDTO, toRefundDTO } from '../booking/booking.mapper';
import { isUuid } from '../../core/utils/validators';
import { paymentService } from './payment.service';
import { refundService } from './refund.service';
import { razorpayWebhookHandler } from './payment.webhook';
import { BadRequestError, NotFoundError } from '../../core/errors';
import { StatusCodes } from 'http-status-codes';
import env from '../../config/environment';

const router = Router();

const idempotencyKeyOf = (req: Request): string | undefined => {
  const key = req.header('Idempotency-Key');
  if (key === undefined) return undefined;
  if (!/^[A-Za-z0-9_\-:.]{8,128}$/.test(key)) throw new BadRequestError('Invalid Idempotency-Key header');
  return key;
};

const createOrderDto = z.object({ bookingId: z.string().min(1) }).strict();

const verifyDto = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

const refundDto = z.object({
  amountPaise: z.number().int().positive(),
  note: z.string().max(500).optional(),
}).strict();

// POST /payments/webhook — Razorpay events (raw body, signature verified). Alias kept for old config.
router.post('/webhook', razorpayWebhookHandler);
router.post('/webhook/razorpay', razorpayWebhookHandler);

// POST /payments/order — create the Razorpay order for a held booking
router.post('/order', authenticate, validate(createOrderDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const order = await paymentService.createOrder(req.body.bookingId, req.user!.userId, idempotencyKeyOf(req));
    res.status(StatusCodes.CREATED).json({ success: true, data: order });
  } catch (error) { next(error); }
});

// POST /payments/verify — verify the Razorpay Checkout response, then confirm from provider state
router.post('/verify', authenticate, validate(verifyDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await paymentService.verifyCheckout(req.user!.userId, {
      orderId: req.body.razorpay_order_id,
      paymentId: req.body.razorpay_payment_id,
      signature: req.body.razorpay_signature,
    });
    res.status(StatusCodes.OK).json({ success: true, data: result });
  } catch (error) { next(error); }
});

// POST /payments/simulate-success — only when ENABLE_PAYMENT_SIMULATION is on (off in production)
if (env.ENABLE_PAYMENT_SIMULATION) {
  router.post('/simulate-success', authenticate, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { bookingId } = req.body ?? {};
      if (!isUuid(bookingId)) throw new BadRequestError('bookingId is required');
      const result = await paymentService.simulateSuccess(req.user!.userId, bookingId);
      res.status(StatusCodes.OK).json({ success: true, data: result });
    } catch (error) { next(error); }
  });
}

// GET /payments/:id — payment details for its customer or an admin
router.get('/:id', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) throw new NotFoundError('Payment');
    const staff = req.user!.role === 'admin' || req.user!.role === 'support';
    const payment = await prisma.payment.findFirst({ where: { id, ...(!staff && { userId: req.user!.userId }) } });
    if (!payment) throw new NotFoundError('Payment');
    const refunds = await prisma.refund.findMany({ where: { paymentId: payment.id }, orderBy: { createdAt: 'desc' } });
    res.status(StatusCodes.OK).json({ success: true, data: { payment: toPaymentDTO(payment), refunds: refunds.map(toRefundDTO) } });
  } catch (error) { next(error); }
});

// POST /payments/:id/refund — admin-initiated (partial or full) refund
router.post('/:id/refund', authenticate, authorize('admin'), validate(refundDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = req.params.id as string;
    if (!isUuid(id)) throw new NotFoundError('Payment');
    const payment = await prisma.payment.findFirst({ where: { id, status: { in: ['captured', 'partially_refunded'] } } });
    if (!payment) throw new NotFoundError('Refundable payment');

    const key = idempotencyKeyOf(req);
    if (!key) throw new BadRequestError('Idempotency-Key header is required for refunds');
    const refund = await refundService.initiate({
      payment,
      amountPaise: req.body.amountPaise,
      reason: 'admin',
      note: req.body.note,
      idempotencyKey: `admin:${payment.id}:${key}`,
      actor: { userId: req.user!.userId, role: req.user!.role },
    });
    if (!refund) throw new BadRequestError('Nothing left to refund on this payment');
    res.status(StatusCodes.CREATED).json({ success: true, data: { refund: toRefundDTO(refund) } });
  } catch (error) { next(error); }
});

export default router;

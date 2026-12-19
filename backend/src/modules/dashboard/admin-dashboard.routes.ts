import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma, Prisma } from '../../lib/prisma';
import { authenticate, authorize } from '../../core/middleware/auth';
import { validate } from '../../core/middleware/validate';
import { NotFoundError } from '../../core/errors';
import { uuid, pageQuery, paginate } from '../../core/utils/validators';
import { audit } from '../audit/audit.service';
import { bookingInclude, toBookingDTO, toPaymentDTO, toRefundDTO } from '../booking/booking.mapper';
import { propertyInclude, toPropertyDTO } from '../property/property.mapper';
import { PAYMENT_STATUS_RANK } from '../payment/payment-status';

/**
 * Admin portal API (plan §4.3, §10). Admins have full access; support staff (plan §11.2) get
 * read-only access to bookings, transactions and refunds.
 */
const router = Router();
router.use(authenticate);
const adminOnly = authorize('admin');
const staff = authorize('admin', 'support');

const BOOKING_STATUSES = ['held', 'pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled', 'expired', 'no_show'] as const;
const userSelect = { select: { id: true, firstName: true, lastName: true, email: true } } as const;

// GET /overview (also /dashboard)
const overview = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [totalUsers, totalProviders, totalProperties, pendingProperties, totalBookings, gross, refunded, recent] = await Promise.all([
      prisma.user.count({ where: { role: 'user' } }),
      prisma.user.count({ where: { role: 'provider' } }),
      prisma.property.count(),
      prisma.property.count({ where: { status: 'pending' } }),
      prisma.booking.count(),
      prisma.payment.aggregate({ where: { status: { in: ['captured', 'partially_refunded', 'refunded'] } }, _sum: { amountPaise: true } }),
      prisma.refund.aggregate({ where: { status: 'processed' }, _sum: { amountPaise: true } }),
      prisma.booking.findMany({ include: bookingInclude, orderBy: { createdAt: 'desc' }, take: 10 }),
    ]);
    res.json({
      success: true,
      data: {
        stats: {
          totalUsers, totalProviders, totalProperties, pendingProperties, totalBookings,
          grossPaise: gross._sum.amountPaise ?? 0,
          refundedPaise: refunded._sum.amountPaise ?? 0,
        },
        recentBookings: recent.map((b) => toBookingDTO(b, { includeGuest: true })),
      },
    });
  } catch (error) { next(error); }
};
router.get('/overview', adminOnly, overview);
router.get('/dashboard', adminOnly, overview);

// GET /users
router.get('/users', adminOnly, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.extend({ role: z.enum(['user', 'provider', 'admin', 'support']).optional() }).parse(req.query);
    const where = q.role ? { role: q.role } : {};
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: { id: true, email: true, firstName: true, lastName: true, role: true, isActive: true, isEmailVerified: true, createdAt: true, lastLoginAt: true },
        orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      prisma.user.count({ where }),
    ]);
    res.json({ success: true, data: { users, pagination: paginate(q.page, q.limit, total) } });
  } catch (error) { next(error); }
});

// GET /properties/pending — listings awaiting approval
router.get('/properties/pending', adminOnly, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.parse(req.query);
    const where = { status: 'pending' as const };
    const [properties, total] = await Promise.all([
      prisma.property.findMany({
        where, include: { ...propertyInclude, host: userSelect }, orderBy: { createdAt: 'asc' },
        skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      prisma.property.count({ where }),
    ]);
    res.json({
      success: true,
      data: {
        properties: properties.map((p) => ({ ...toPropertyDTO(p), host: p.host })),
        pagination: paginate(q.page, q.limit, total),
      },
    });
  } catch (error) { next(error); }
});

const rejectDto = z.object({ reason: z.string().trim().min(3).max(1000) }).strict();

const moderate = (decision: 'approve' | 'reject') =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = uuid.parse(req.params.id);
      const reason: string | undefined = req.body?.reason;
      const result = await prisma.property.updateMany({
        where: { id, status: { in: decision === 'approve' ? ['pending', 'rejected', 'suspended'] : ['pending', 'active'] } },
        data: {
          status: decision === 'approve' ? 'active' : 'rejected',
          isVerified: decision === 'approve',
          reviewedById: req.user!.userId,
          reviewedAt: new Date(),
          rejectionReason: decision === 'reject' ? reason : null,
        },
      });
      if (result.count === 0) throw new NotFoundError('Property awaiting this decision');
      await audit({ userId: req.user!.userId, role: req.user!.role }, `property.${decision}`, 'property', id, { reason });
      const property = await prisma.property.findUniqueOrThrow({ where: { id }, include: propertyInclude });
      res.json({ success: true, data: { property: toPropertyDTO(property) } });
    } catch (error) { next(error); }
  };
router.patch('/properties/:id/approve', adminOnly, moderate('approve'));
router.patch('/properties/:id/reject', adminOnly, validate(rejectDto), moderate('reject'));

// GET /bookings
router.get('/bookings', staff, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.extend({ status: z.enum(BOOKING_STATUSES).optional() }).parse(req.query);
    const where = q.status ? { status: q.status } : {};
    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({ where, include: bookingInclude, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      prisma.booking.count({ where }),
    ]);
    res.json({ success: true, data: { bookings: bookings.map((b) => toBookingDTO(b, { includeGuest: true })), pagination: paginate(q.page, q.limit, total) } });
  } catch (error) { next(error); }
});

// GET /transactions — payments, optionally only those flagged for amount mismatch
router.get('/transactions', staff, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.extend({
      status: z.enum(Object.keys(PAYMENT_STATUS_RANK) as [keyof typeof PAYMENT_STATUS_RANK, ...Array<keyof typeof PAYMENT_STATUS_RANK>]).optional(),
      flagged: z.enum(['true', 'false']).optional(),
    }).parse(req.query);
    const where: Prisma.PaymentWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.flagged === 'true' && { mismatchReason: { not: null } }),
    };
    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where, include: { user: userSelect, booking: { select: { bookingCode: true, status: true } } },
        orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      prisma.payment.count({ where }),
    ]);
    res.json({
      success: true,
      data: { payments: payments.map((p) => ({ ...toPaymentDTO(p), user: p.user, booking: p.booking })), pagination: paginate(q.page, q.limit, total) },
    });
  } catch (error) { next(error); }
});

// GET /refunds
router.get('/refunds', staff, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.extend({ status: z.enum(['requested', 'pending', 'processed', 'failed']).optional() }).parse(req.query);
    const where = q.status ? { status: q.status } : {};
    const [refunds, total] = await Promise.all([
      prisma.refund.findMany({
        where, include: { user: userSelect, booking: { select: { bookingCode: true } } },
        orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      prisma.refund.count({ where }),
    ]);
    res.json({
      success: true,
      data: { refunds: refunds.map((r) => ({ ...toRefundDTO(r), user: r.user, booking: r.booking })), pagination: paginate(q.page, q.limit, total) },
    });
  } catch (error) { next(error); }
});

// GET /audit
router.get('/audit', adminOnly, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.extend({ resourceType: z.string().max(40).optional(), resourceId: z.string().max(64).optional() }).parse(req.query);
    const where = { ...(q.resourceType && { resourceType: q.resourceType }), ...(q.resourceId && { resourceId: q.resourceId }) };
    const [entries, total] = await Promise.all([
      prisma.auditLog.findMany({ where, include: { actor: userSelect }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
      prisma.auditLog.count({ where }),
    ]);
    res.json({ success: true, data: { entries, pagination: paginate(q.page, q.limit, total) } });
  } catch (error) { next(error); }
});

export default router;

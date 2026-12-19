import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import type { BookingStatus } from '../../generated/prisma/client';
import { bookingService } from '../booking/booking.service';
import { bookingInclude, toBookingDTO } from '../booking/booking.mapper';
import { authenticate } from '../../core/middleware/auth';

/** Customer dashboard. */
const router = Router();
router.use(authenticate);

const PAID: BookingStatus[] = ['confirmed', 'checked_in', 'completed', 'no_show'];

router.get('/overview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const [totalBookings, activeBookings, completedBookings, cancelledBookings, spent, cancelledSpend, unreadNotifications, recent] = await Promise.all([
      prisma.booking.count({ where: { userId } }),
      prisma.booking.count({ where: { userId, status: { in: ['held', 'pending_payment', 'confirmed', 'checked_in'] } } }),
      prisma.booking.count({ where: { userId, status: 'completed' } }),
      prisma.booking.count({ where: { userId, status: 'cancelled' } }),
      prisma.booking.aggregate({ where: { userId, status: { in: PAID } }, _sum: { totalPaise: true } }),
      prisma.booking.aggregate({ where: { userId, status: 'cancelled', confirmedPaymentId: { not: null } }, _sum: { totalPaise: true, refundPaise: true } }),
      prisma.notification.count({ where: { userId, read: false } }),
      prisma.booking.findMany({ where: { userId }, include: bookingInclude, orderBy: { createdAt: 'desc' }, take: 5 }),
    ]);
    const keptOnCancellations = (cancelledSpend._sum.totalPaise ?? 0) - (cancelledSpend._sum.refundPaise ?? 0);
    res.json({
      success: true,
      data: {
        stats: {
          totalBookings, activeBookings, completedBookings, cancelledBookings, unreadNotifications,
          totalSpentPaise: (spent._sum.totalPaise ?? 0) + Math.max(0, keptOnCancellations),
        },
        recentBookings: recent.map((b) => toBookingDTO(b)),
      },
    });
  } catch (error) { next(error); }
});

router.get('/bookings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(50).default(10),
      status: z.enum(['held', 'pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled', 'expired', 'no_show']).optional(),
    }).parse(req.query);
    res.json({ success: true, data: await bookingService.getUserBookings(req.user!.userId, q.page, q.limit, q.status) });
  } catch (error) { next(error); }
});

router.get('/spending', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await prisma.$queryRaw<{ month: string; totalPaise: bigint; count: bigint }[]>`
      SELECT to_char(date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM') AS month,
             SUM(total_paise) AS "totalPaise", COUNT(*) AS count
      FROM bookings
      WHERE user_id = ${req.user!.userId}::uuid
        AND status IN ('confirmed', 'checked_in', 'completed', 'no_show')
        AND created_at >= now() - interval '6 months'
      GROUP BY 1 ORDER BY 1`;
    res.json({ success: true, data: rows.map((r) => ({ _id: r.month, month: r.month, totalPaise: Number(r.totalPaise), count: Number(r.count) })) });
  } catch (error) { next(error); }
});

export default router;

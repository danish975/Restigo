import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import type { BookingStatus } from '../../generated/prisma/client';
import { bookingService } from '../booking/booking.service';
import { bookingInclude, toBookingDTO } from '../booking/booking.mapper';
import { propertyInclude, toPropertyDTO } from '../property/property.mapper';
import { authenticate, authorize } from '../../core/middleware/auth';

/** Host portal API (plan §4.2). Data is always scoped to properties the caller owns. */
const router = Router();
router.use(authenticate, authorize('provider', 'admin'));

const REVENUE_STATUSES: BookingStatus[] = ['confirmed', 'checked_in', 'completed', 'no_show'];
const BOOKING_STATUSES = ['held', 'pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled', 'expired', 'no_show'] as const;

// GET /overview (also /dashboard)
const overview = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const hostId = req.user!.userId;
    const mine = { property: { hostId } };
    const [revenue, refunds, activeBookings, totalProperties, pendingProperties, totalRooms, upcoming] = await Promise.all([
      prisma.booking.aggregate({ where: { ...mine, status: { in: REVENUE_STATUSES } }, _sum: { totalPaise: true } }),
      prisma.booking.aggregate({ where: { ...mine, status: 'cancelled' }, _sum: { refundPaise: true, totalPaise: true } }),
      prisma.booking.count({ where: { ...mine, status: { in: ['confirmed', 'checked_in'] } } }),
      prisma.property.count({ where: { hostId } }),
      prisma.property.count({ where: { hostId, status: 'pending' } }),
      prisma.roomUnit.count({ where: { status: 'active', roomType: { property: { hostId } } } }),
      prisma.booking.findMany({
        where: { ...mine, status: { in: ['confirmed', 'checked_in'] }, endsAt: { gte: new Date() } },
        include: bookingInclude,
        orderBy: { startsAt: 'asc' },
        take: 10,
      }),
    ]);
    // A cancelled paid stay keeps the non-refunded part as revenue
    const retainedFromCancellations = (refunds._sum.totalPaise ?? 0) - (refunds._sum.refundPaise ?? 0);
    res.json({
      success: true,
      data: {
        stats: {
          revenuePaise: (revenue._sum.totalPaise ?? 0) + Math.max(0, retainedFromCancellations),
          activeBookings, totalProperties, pendingProperties, totalRooms,
        },
        upcomingCheckins: upcoming.map((b) => toBookingDTO(b, { includeGuest: true })),
      },
    });
  } catch (error) { next(error); }
};
router.get('/overview', overview);
router.get('/dashboard', overview);

// GET /bookings — reservations at the caller's properties
const bookingsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(BOOKING_STATUSES).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
router.get('/bookings', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = bookingsQuery.parse(req.query);
    res.json({ success: true, data: await bookingService.listHostBookings(req.user!.userId, q) });
  } catch (error) { next(error); }
});

// GET /properties — the caller's properties with moderation status
router.get('/properties', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const properties = await prisma.property.findMany({ where: { hostId: req.user!.userId }, include: propertyInclude, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data: { properties: properties.map((p) => toPropertyDTO(p)) } });
  } catch (error) { next(error); }
});

// GET /earnings (also /revenue) — monthly revenue for the last six months (by stay month, IST)
const earnings = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await prisma.$queryRaw<{ month: string; revenuePaise: bigint; bookings: bigint }[]>`
      SELECT to_char(date_trunc('month', b.starts_at AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM') AS month,
             SUM(b.total_paise) AS "revenuePaise",
             COUNT(*) AS bookings
      FROM bookings b
      JOIN properties p ON p.id = b.property_id
      WHERE p.host_id = ${req.user!.userId}::uuid
        AND b.status IN ('confirmed', 'checked_in', 'completed', 'no_show')
        AND b.starts_at >= now() - interval '6 months'
      GROUP BY 1
      ORDER BY 1`;
    res.json({
      success: true,
      data: rows.map((r) => ({ _id: r.month, month: r.month, revenuePaise: Number(r.revenuePaise), bookings: Number(r.bookings) })),
    });
  } catch (error) { next(error); }
};
router.get('/earnings', earnings);
router.get('/revenue', earnings);

export default router;

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { authenticate, authorize } from '../../core/middleware/auth';
import { validate } from '../../core/middleware/validate';
import { NotFoundError } from '../../core/errors';
import { uuid, ymd } from '../../core/utils/validators';
import { availabilityService, occupyingBookings } from './availability.service';

/**
 * Availability and host blocks. Inventory is computed (operating hours − bookings − blocks),
 * so there is nothing to pre-generate.
 */
const router = Router();

const actorOf = (req: Request) => ({ userId: req.user!.userId, role: req.user!.role });

// GET /inventory/availability?roomId&date — hour-by-hour availability of a room type
router.get('/availability', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = z.object({ roomId: uuid, date: ymd.optional() }).parse(req.query);
    res.json({ success: true, data: await availabilityService.daySlots(q.roomId, q.date) });
  } catch (error) { next(error); }
});

const blockDto = z.object({
  roomUnitId: uuid,
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  reason: z.string().trim().min(1).max(200),
}).strict();

// POST /inventory/blocks — block a unit (maintenance, private use); rejects overlaps with bookings
router.post('/blocks', authenticate, authorize('provider', 'admin'), validate(blockDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const block = await availabilityService.createBlock(actorOf(req), req.body);
    res.status(201).json({ success: true, data: { block } });
  } catch (error) { next(error); }
});

// GET /inventory/blocks?propertyId&from&to — blocks at the caller's property
router.get('/blocks', authenticate, authorize('provider', 'admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = z.object({ propertyId: uuid, from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
    const property = await prisma.property.findFirst({
      where: { id: q.propertyId, ...(req.user!.role !== 'admin' && { hostId: req.user!.userId }) },
      select: { id: true },
    });
    if (!property) throw new NotFoundError('Property');
    const blocks = await prisma.availabilityBlock.findMany({
      where: {
        roomUnit: { roomType: { propertyId: property.id } },
        ...(q.to && { startsAt: { lt: q.to } }),
        endsAt: { gt: q.from ?? new Date() },
      },
      include: { roomUnit: { select: { roomNumber: true, roomType: { select: { id: true, name: true } } } } },
      orderBy: { startsAt: 'asc' },
    });
    res.json({ success: true, data: { blocks } });
  } catch (error) { next(error); }
});

// DELETE /inventory/blocks/:id
router.delete('/blocks/:id', authenticate, authorize('provider', 'admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await availabilityService.deleteBlock(actorOf(req), uuid.parse(req.params.id));
    res.json({ success: true, message: 'Block removed' });
  } catch (error) { next(error); }
});

// GET /inventory/stats/:propertyId — occupancy for the next 7 days (owner/admin)
router.get('/stats/:propertyId', authenticate, authorize('provider', 'admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const propertyId = uuid.parse(req.params.propertyId);
    const property = await prisma.property.findFirst({
      where: { id: propertyId, ...(req.user!.role !== 'admin' && { hostId: req.user!.userId }) },
    });
    if (!property) throw new NotFoundError('Property');

    const now = new Date();
    const horizon = new Date(now.getTime() + 7 * 86_400_000);
    const [units, bookings] = await Promise.all([
      prisma.roomUnit.count({ where: { status: 'active', roomType: { propertyId } } }),
      prisma.booking.findMany({
        where: { propertyId, startsAt: { lt: horizon }, endsAt: { gt: now }, ...occupyingBookings(now) },
        select: { startsAt: true, endsAt: true, totalPaise: true, status: true },
      }),
    ]);
    const openHoursPerDay = property.is24Hours ? 24 : (property.closeMinute - property.openMinute) / 60;
    const capacityHours = units * openHoursPerDay * 7;
    const bookedHours = bookings.reduce((sum, b) => {
      const from = Math.max(b.startsAt.getTime(), now.getTime());
      const to = Math.min(b.endsAt.getTime(), horizon.getTime());
      return sum + Math.max(0, to - from) / 3_600_000;
    }, 0);

    res.json({
      success: true,
      data: {
        windowDays: 7,
        units,
        capacityHours,
        bookedHours: Math.round(bookedHours * 10) / 10,
        occupancyRate: capacityHours > 0 ? Math.round((bookedHours / capacityHours) * 100) : 0,
        upcomingBookings: bookings.length,
        bookedRevenuePaise: bookings.filter((b) => b.status !== 'held').reduce((s, b) => s + b.totalPaise, 0),
      },
    });
  } catch (error) { next(error); }
});

export default router;

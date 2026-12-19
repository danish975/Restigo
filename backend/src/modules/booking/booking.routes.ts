import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { bookingService, HostAction, HoldInput } from './booking.service';
import { authenticate, authorize } from '../../core/middleware/auth';
import { validate } from '../../core/middleware/validate';
import { BadRequestError } from '../../core/errors';
import { uuid } from '../../core/utils/validators';
import { StatusCodes } from 'http-status-codes';

const router = Router();

const BOOKING_STATUSES = ['held', 'pending_payment', 'confirmed', 'checked_in', 'completed', 'cancelled', 'expired', 'no_show'] as const;

/** A stay: one room type, a [startsAt, endsAt) interval in whole hours (ISO-8601 instants). */
const stayDto = z.object({
  roomId: uuid, // room type id, as listed under `rooms` on GET /properties/:slug
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  guests: z.object({
    adults: z.number().int().min(1).max(20).default(1),
    children: z.number().int().min(0).max(20).default(0),
  }).default({ adults: 1, children: 0 }),
}).strict();

const toHoldInput = (body: z.infer<typeof stayDto>): HoldInput => ({
  roomTypeId: body.roomId, startsAt: body.startsAt, endsAt: body.endsAt, guests: body.guests,
});

const cancelDto = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  status: z.enum(BOOKING_STATUSES).optional(),
});

const idempotencyKeyOf = (req: Request): string | undefined => {
  const key = req.header('Idempotency-Key');
  if (key === undefined) return undefined;
  if (!/^[A-Za-z0-9_\-:.]{8,128}$/.test(key)) throw new BadRequestError('Invalid Idempotency-Key header');
  return key;
};

const actorOf = (req: Request) => ({ userId: req.user!.userId, role: req.user!.role });

// POST /bookings/quote — server-side price + availability for a stay (reserves nothing)
router.post('/quote', validate(stayDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const quote = await bookingService.quote(toHoldInput(req.body));
    res.status(StatusCodes.OK).json({ success: true, data: quote });
  } catch (error) { next(error); }
});

// POST /bookings/hold — hold a physical unit for HOLD_DURATION_MINUTES. Send an Idempotency-Key.
router.post('/hold', authenticate, validate(stayDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await bookingService.createHold(req.user!.userId, toHoldInput(req.body), idempotencyKeyOf(req));
    res.status(result.replayed ? StatusCodes.OK : StatusCodes.CREATED).json({ success: true, data: result });
  } catch (error) { next(error); }
});

// POST /bookings/:id/pay-at-hotel — confirm an active hold for settlement at the property.
router.post('/:id/pay-at-hotel', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const booking = await bookingService.confirmPayAtHotel(String(req.params.id), req.user!.userId);
    res.status(StatusCodes.OK).json({ success: true, data: { booking } });
  } catch (error) { next(error); }
});

// GET /bookings and GET /bookings/me — the customer's bookings
const listMine = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = listQuery.parse(req.query);
    const result = await bookingService.getUserBookings(req.user!.userId, q.page, q.limit, q.status);
    res.status(StatusCodes.OK).json({ success: true, data: result });
  } catch (error) { next(error); }
};
router.get('/', authenticate, listMine);
router.get('/me', authenticate, listMine);

// GET /bookings/:id — customer, owning host, admin or support
router.get('/:id', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await bookingService.getBookingForActor(String(req.params.id), actorOf(req));
    res.status(StatusCodes.OK).json({ success: true, data: result });
  } catch (error) { next(error); }
});

// POST /bookings/:id/cancel — customer (own booking) or admin; refund follows the property policy
router.post('/:id/cancel', authenticate, validate(cancelDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await bookingService.cancelBooking(String(req.params.id), actorOf(req), req.body.reason);
    res.status(StatusCodes.OK).json({ success: true, data: result });
  } catch (error) { next(error); }
});

// POST /bookings/:id/check-in | check-out | no-show — property owner or admin
const hostAction = (action: HostAction) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const booking = await bookingService.hostTransition(String(req.params.id), actorOf(req), action);
      res.status(StatusCodes.OK).json({ success: true, data: { booking } });
    } catch (error) { next(error); }
  };
router.post('/:id/check-in', authenticate, authorize('provider', 'admin'), hostAction('check_in'));
router.post('/:id/check-out', authenticate, authorize('provider', 'admin'), hostAction('check_out'));
router.post('/:id/no-show', authenticate, authorize('provider', 'admin'), hostAction('no_show'));

export default router;

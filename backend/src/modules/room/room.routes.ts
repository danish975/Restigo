import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma, Prisma } from '../../lib/prisma';
import { authenticate, authorize } from '../../core/middleware/auth';
import { validate } from '../../core/middleware/validate';
import { NotFoundError, BadRequestError } from '../../core/errors';
import { rupeesToPaise } from '../../core/utils/money';
import { uuid, ymd } from '../../core/utils/validators';
import { StatusCodes } from 'http-status-codes';
import { roomTypeInclude, toRoomTypeDTO } from '../property/property.mapper';
import { audit } from '../audit/audit.service';

/**
 * Room types (what guests choose and pay for), physical room units (what a booking occupies)
 * and hourly pricing rules. Every write checks that the caller owns the property (or is admin).
 */
const router = Router();

const CATEGORIES = ['standard', 'deluxe', 'suite', 'pod', 'capsule', 'desk', 'meeting_room', 'private_office', 'lounge_seat'] as const;

const unitDto = z.object({
  roomNumber: z.string().trim().min(1).max(20),
  floor: z.number().int().min(-5).max(200).optional(),
});

const roomTypeFields = {
  name: z.string().trim().min(1).max(100),
  type: z.enum(CATEGORIES),
  description: z.string().max(2000).optional(),
  images: z.array(z.string().url()).max(10).default([]),
  capacity: z.object({ adults: z.number().int().min(1).max(20).default(1), children: z.number().int().min(0).max(20).default(0) }),
  basePrice: z.number().min(0), // rupees per hour
  currency: z.literal('INR').default('INR'),
  amenities: z.array(z.string().max(40)).max(30).default([]),
  size: z.object({ value: z.number().min(0), unit: z.enum(['sqft', 'sqm']).default('sqft') }).optional(),
  bedConfiguration: z.string().max(100).optional(),
};

const createRoomDto = z.object({
  propertyId: uuid,
  ...roomTypeFields,
  // A room type needs at least one physical unit to be bookable. `roomNumber`/`floor` keep the
  // old single-room request shape working; `units` creates several at once.
  roomNumber: z.string().trim().min(1).max(20).optional(),
  floor: z.number().int().optional(),
  units: z.array(unitDto).max(200).optional(),
}).strict();

const updateRoomDto = z.object({ ...roomTypeFields, isActive: z.boolean() }).partial().strict();

const updateUnitDto = z.object({ status: z.enum(['active', 'maintenance', 'retired']).optional(), floor: z.number().int().optional() }).strict();

const minute = z.number().int().min(0).max(1440);
const pricingRuleDto = z.object({
  name: z.string().trim().min(1).max(100),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  validFrom: ymd.optional(),
  validTo: ymd.optional(),
  startMinute: minute.optional(),
  endMinute: minute.optional(),
  hourlyPrice: z.number().min(0), // rupees
  priority: z.number().int().min(0).max(1000).default(0),
}).strict().refine((r) => (r.startMinute === undefined) === (r.endMinute === undefined), 'Give both startMinute and endMinute, or neither')
  .refine((r) => r.startMinute === undefined || r.endMinute! > r.startMinute, 'endMinute must be after startMinute')
  .refine((r) => !r.validFrom || !r.validTo || r.validFrom <= r.validTo, 'validFrom must not be after validTo');

const actorOf = (req: Request) => ({ userId: req.user!.userId, role: req.user!.role });

/** Room type owned by the caller (admins: any); 404 otherwise so others' rooms aren't revealed. */
const ownedRoomType = async (req: Request, roomTypeId: string) => {
  const room = await prisma.roomType.findFirst({
    where: { id: roomTypeId, ...(req.user!.role !== 'admin' && { property: { hostId: req.user!.userId } }) },
  });
  if (!room) throw new NotFoundError('Room');
  return room;
};

const toRuleDTO = (r: Prisma.PricingRuleGetPayload<object>) => ({
  id: r.id,
  roomTypeId: r.roomTypeId,
  name: r.name,
  daysOfWeek: r.daysOfWeek,
  validFrom: r.validFrom?.toISOString().slice(0, 10) ?? null,
  validTo: r.validTo?.toISOString().slice(0, 10) ?? null,
  startMinute: r.startMinute,
  endMinute: r.endMinute,
  hourlyPrice: r.hourlyPricePaise / 100,
  hourlyPricePaise: r.hourlyPricePaise,
  priority: r.priority,
  isActive: r.isActive,
});

// POST /rooms — create a room type with its physical units
router.post('/', authenticate, authorize('provider', 'admin'), validate(createRoomDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as z.infer<typeof createRoomDto>;
    const property = await prisma.property.findFirst({
      where: { id: input.propertyId, ...(req.user!.role !== 'admin' && { hostId: req.user!.userId }) },
      select: { id: true },
    });
    if (!property) throw new NotFoundError('Property');

    const units = input.units ?? (input.roomNumber ? [{ roomNumber: input.roomNumber, floor: input.floor }] : []);
    if (units.length === 0) throw new BadRequestError('Add at least one room unit (roomNumber or units[])');

    const room = await prisma.roomType.create({
      data: {
        propertyId: property.id,
        name: input.name,
        category: input.type,
        description: input.description,
        images: input.images,
        amenities: input.amenities,
        capacityAdults: input.capacity.adults,
        capacityChildren: input.capacity.children,
        basePricePaise: rupeesToPaise(input.basePrice),
        sizeValue: input.size?.value,
        sizeUnit: input.size?.unit,
        bedConfiguration: input.bedConfiguration,
        units: { create: units.map((u) => ({ roomNumber: u.roomNumber, floor: u.floor })) },
      },
      include: roomTypeInclude,
    });
    res.status(StatusCodes.CREATED).json({ success: true, data: { room: toRoomTypeDTO(room) } });
  } catch (error) { next(error); }
});

// PATCH /rooms/:id — update a room type
router.patch('/:id', authenticate, authorize('provider', 'admin'), validate(updateRoomDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const room = await ownedRoomType(req, uuid.parse(req.params.id));
    const input = req.body as z.infer<typeof updateRoomDto>;
    const updated = await prisma.roomType.update({
      where: { id: room.id },
      data: {
        name: input.name,
        category: input.type,
        description: input.description,
        images: input.images,
        amenities: input.amenities,
        capacityAdults: input.capacity?.adults,
        capacityChildren: input.capacity?.children,
        basePricePaise: input.basePrice !== undefined ? rupeesToPaise(input.basePrice) : undefined,
        sizeValue: input.size?.value,
        sizeUnit: input.size?.unit,
        bedConfiguration: input.bedConfiguration,
        isActive: input.isActive,
      },
      include: roomTypeInclude,
    });
    res.status(StatusCodes.OK).json({ success: true, data: { room: toRoomTypeDTO(updated) } });
  } catch (error) { next(error); }
});

// GET /rooms/:id/units — physical units of a room type (owner/admin)
router.get('/:id/units', authenticate, authorize('provider', 'admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const room = await ownedRoomType(req, uuid.parse(req.params.id));
    const units = await prisma.roomUnit.findMany({ where: { roomTypeId: room.id }, orderBy: { roomNumber: 'asc' } });
    res.status(StatusCodes.OK).json({ success: true, data: { units } });
  } catch (error) { next(error); }
});

// POST /rooms/:id/units — add a physical unit
router.post('/:id/units', authenticate, authorize('provider', 'admin'), validate(unitDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const room = await ownedRoomType(req, uuid.parse(req.params.id));
    const unit = await prisma.roomUnit.create({ data: { roomTypeId: room.id, roomNumber: req.body.roomNumber, floor: req.body.floor } });
    res.status(StatusCodes.CREATED).json({ success: true, data: { unit } });
  } catch (error) { next(error); }
});

// PATCH /rooms/units/:unitId — change a unit's status (e.g. maintenance) or floor
router.patch('/units/:unitId', authenticate, authorize('provider', 'admin'), validate(updateUnitDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const unitId = uuid.parse(req.params.unitId);
    const unit = await prisma.roomUnit.findFirst({
      where: { id: unitId, ...(req.user!.role !== 'admin' && { roomType: { property: { hostId: req.user!.userId } } }) },
    });
    if (!unit) throw new NotFoundError('Room unit');
    const updated = await prisma.roomUnit.update({ where: { id: unit.id }, data: req.body });
    await audit(actorOf(req), 'room_unit.update', 'room_unit', unit.id, req.body);
    res.status(StatusCodes.OK).json({ success: true, data: { unit: updated } });
  } catch (error) { next(error); }
});

// GET /rooms/:id/pricing-rules
router.get('/:id/pricing-rules', authenticate, authorize('provider', 'admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const room = await ownedRoomType(req, uuid.parse(req.params.id));
    const rules = await prisma.pricingRule.findMany({ where: { roomTypeId: room.id }, orderBy: [{ priority: 'desc' }, { name: 'asc' }] });
    res.status(StatusCodes.OK).json({ success: true, data: { rules: rules.map(toRuleDTO) } });
  } catch (error) { next(error); }
});

// POST /rooms/:id/pricing-rules — weekday / date / time-of-day hourly price
router.post('/:id/pricing-rules', authenticate, authorize('provider', 'admin'), validate(pricingRuleDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const room = await ownedRoomType(req, uuid.parse(req.params.id));
    const input = req.body as z.infer<typeof pricingRuleDto>;
    const rule = await prisma.pricingRule.create({
      data: {
        roomTypeId: room.id,
        name: input.name,
        daysOfWeek: input.daysOfWeek,
        validFrom: input.validFrom ? new Date(`${input.validFrom}T00:00:00Z`) : undefined,
        validTo: input.validTo ? new Date(`${input.validTo}T00:00:00Z`) : undefined,
        startMinute: input.startMinute,
        endMinute: input.endMinute,
        hourlyPricePaise: rupeesToPaise(input.hourlyPrice),
        priority: input.priority,
      },
    });
    await audit(actorOf(req), 'pricing_rule.create', 'pricing_rule', rule.id, { roomTypeId: room.id });
    res.status(StatusCodes.CREATED).json({ success: true, data: { rule: toRuleDTO(rule) } });
  } catch (error) { next(error); }
});

// DELETE /rooms/pricing-rules/:ruleId
router.delete('/pricing-rules/:ruleId', authenticate, authorize('provider', 'admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ruleId = uuid.parse(req.params.ruleId);
    const rule = await prisma.pricingRule.findFirst({
      where: { id: ruleId, ...(req.user!.role !== 'admin' && { roomType: { property: { hostId: req.user!.userId } } }) },
    });
    if (!rule) throw new NotFoundError('Pricing rule');
    await prisma.pricingRule.delete({ where: { id: rule.id } });
    await audit(actorOf(req), 'pricing_rule.delete', 'pricing_rule', rule.id, { roomTypeId: rule.roomTypeId });
    res.status(StatusCodes.OK).json({ success: true, message: 'Pricing rule deleted' });
  } catch (error) { next(error); }
});

// GET /rooms/:propertyId — active room types for a property (public)
router.get('/:propertyId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rooms = await prisma.roomType.findMany({
      where: { propertyId: uuid.parse(req.params.propertyId), isActive: true },
      include: roomTypeInclude,
      orderBy: [{ basePricePaise: 'asc' }, { name: 'asc' }],
    });
    res.status(StatusCodes.OK).json({ success: true, data: { rooms: rooms.map(toRoomTypeDTO) } });
  } catch (error) { next(error); }
});

export default router;

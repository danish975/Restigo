import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma, Prisma } from '../../lib/prisma';
import { authenticate, authorize } from '../../core/middleware/auth';
import { validate } from '../../core/middleware/validate';
import { NotFoundError, BadRequestError } from '../../core/errors';
import { isValidTimeZone } from '../../core/utils/time';
import { pageQuery, paginate } from '../../core/utils/validators';
import { rupeesToPaise } from '../../core/utils/money';
import { StatusCodes } from 'http-status-codes';
import {
  propertyInclude, roomTypeInclude, toPropertyDTO, toRoomTypeDTO, hhmmToMinutes,
} from './property.mapper';

const router = Router();

const PROPERTY_TYPES = ['hotel', 'transit_room', 'coworking', 'nap_pod', 'lounge', 'capsule_hotel', 'meeting_room', 'short_stay_apartment'] as const;
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use HH:MM');

const createPropertyDto = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().min(10).max(5000),
  type: z.enum(PROPERTY_TYPES),
  timezone: z.string().refine(isValidTimeZone, 'Unknown IANA timezone').default('Asia/Kolkata'),
  images: z.array(z.string().url()).max(20).default([]),
  location: z.object({
    coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]), // [lng, lat]
    address: z.string().trim().min(1),
    city: z.string().trim().min(1).max(100),
    state: z.string().trim().min(1).max(100),
    country: z.string().trim().min(1).max(100),
    zipCode: z.string().max(20).optional(),
    landmark: z.string().max(200).optional(),
  }),
  amenities: z.array(z.string()).default([]),
  payAtHotel: z.boolean().default(false),
  policies: z.object({
    cancellationPolicy: z.enum(['flexible', 'moderate', 'strict']).default('moderate'),
    minBookingHours: z.number().int().min(1).default(1),
    maxBookingHours: z.number().int().max(72).default(24),
    turnoverMinutes: z.number().int().min(0).max(240).default(0),
    allowPets: z.boolean().default(false),
    smokingAllowed: z.boolean().default(false),
  }).default({}),
  contact: z.object({
    phone: z.string().min(1).max(20),
    email: z.string().email(),
    website: z.string().url().optional(),
  }),
  priceRange: z.object({
    min: z.number().min(0),
    max: z.number().min(0),
    currency: z.literal('INR').default('INR'),
  }),
  operatingHours: z.object({
    open: hhmm.default('00:00'),
    close: hhmm.default('24:00'),
    is24Hours: z.boolean().default(false),
    closedDays: z.array(z.number().int().min(0).max(6)).default([]),
  }).default({}),
}).strict();

// Server-managed fields (host, slug, rating, status, verification) are not accepted.
// timezone is fixed after creation because existing bookings were interpreted in it.
const updatePropertyDto = createPropertyDto.omit({ timezone: true }).partial().strict();

type CreateInput = z.infer<typeof createPropertyDto>;
type UpdateInput = z.infer<typeof updatePropertyDto>;

const slugify = (name: string) =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 80)}-${crypto.randomBytes(3).toString('hex')}`;

const amenityLinks = async (codes: string[]) => {
  const unique = [...new Set(codes)];
  const amenities = await prisma.amenity.findMany({ where: { code: { in: unique } }, select: { id: true, code: true } });
  if (amenities.length !== unique.length) {
    const known = new Set(amenities.map((a) => a.code));
    throw new BadRequestError(`Unknown amenities: ${unique.filter((c) => !known.has(c)).join(', ')}`);
  }
  return amenities.map((a) => ({ amenityId: a.id }));
};

/** Maps validated API input onto column values (shared by create and update). */
const toColumns = (input: UpdateInput): Prisma.PropertyUpdateInput => {
  const data: Prisma.PropertyUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.description !== undefined) data.description = input.description;
  if (input.type !== undefined) data.type = input.type;
  if (input.payAtHotel !== undefined) data.payAtHotel = input.payAtHotel;
  if (input.location) {
    Object.assign(data, {
      longitude: input.location.coordinates[0],
      latitude: input.location.coordinates[1],
      addressLine: input.location.address,
      city: input.location.city,
      state: input.location.state,
      country: input.location.country,
      zipCode: input.location.zipCode ?? null,
      landmark: input.location.landmark ?? null,
    });
  }
  if (input.policies) Object.assign(data, input.policies);
  if (input.contact) {
    Object.assign(data, {
      contactPhone: input.contact.phone, contactEmail: input.contact.email, website: input.contact.website ?? null,
    });
  }
  if (input.priceRange) {
    if (input.priceRange.max < input.priceRange.min) throw new BadRequestError('priceRange.max must be ≥ min');
    Object.assign(data, { priceMinPaise: rupeesToPaise(input.priceRange.min), priceMaxPaise: rupeesToPaise(input.priceRange.max) });
  }
  if (input.operatingHours) {
    const open = hhmmToMinutes(input.operatingHours.open);
    const close = hhmmToMinutes(input.operatingHours.close);
    if (!input.operatingHours.is24Hours && close <= open) throw new BadRequestError('Closing time must be after opening time');
    Object.assign(data, { openMinute: open, closeMinute: close, is24Hours: input.operatingHours.is24Hours, closedDays: input.operatingHours.closedDays });
  }
  return data;
};

const activeUnitsCount = async (propertyIds: string[]) => {
  const rows = await prisma.roomUnit.groupBy({
    by: ['roomTypeId'],
    where: { status: 'active', roomType: { propertyId: { in: propertyIds } } },
    _count: true,
  });
  const types = await prisma.roomType.findMany({ where: { id: { in: rows.map((r) => r.roomTypeId) } }, select: { id: true, propertyId: true } });
  const byProperty = new Map<string, number>();
  for (const row of rows) {
    const pid = types.find((t) => t.id === row.roomTypeId)!.propertyId;
    byProperty.set(pid, (byProperty.get(pid) ?? 0) + row._count);
  }
  return byProperty;
};

// GET /properties — active listings (public)
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = pageQuery.extend({ type: z.enum(PROPERTY_TYPES).optional() }).parse(req.query);
    const where: Prisma.PropertyWhereInput = { status: 'active', ...(q.type && { type: q.type }) };
    const [properties, total] = await Promise.all([
      prisma.property.findMany({
        where,
        include: propertyInclude,
        orderBy: [{ featured: 'desc' }, { ratingAverage: 'desc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
      prisma.property.count({ where }),
    ]);
    res.status(StatusCodes.OK).json({
      success: true,
      data: { properties: properties.map((p) => toPropertyDTO(p)), pagination: paginate(q.page, q.limit, total) },
    });
  } catch (error) { next(error); }
});

// GET /properties/provider/mine — the caller's properties (any status)
router.get('/provider/mine', authenticate, authorize('provider'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const properties = await prisma.property.findMany({
      where: { hostId: req.user!.userId },
      include: propertyInclude,
      orderBy: { createdAt: 'desc' },
    });
    const units = await activeUnitsCount(properties.map((p) => p.id));
    res.status(StatusCodes.OK).json({
      success: true,
      data: { properties: properties.map((p) => toPropertyDTO(p, { totalRooms: units.get(p.id) ?? 0 })) },
    });
  } catch (error) { next(error); }
});

// GET /properties/:slug — an active listing with its bookable room types
router.get('/:slug', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const property = await prisma.property.findFirst({
      where: { slug: String(req.params.slug), status: 'active' },
      include: propertyInclude,
    });
    if (!property) throw new NotFoundError('Property');

    const roomTypes = await prisma.roomType.findMany({
      where: { propertyId: property.id, isActive: true, units: { some: { status: 'active' } } },
      include: roomTypeInclude,
      orderBy: [{ basePricePaise: 'asc' }, { name: 'asc' }],
    });
    const totalRooms = roomTypes.reduce((sum, r) => sum + r._count.units, 0);
    res.status(StatusCodes.OK).json({
      success: true,
      data: { property: toPropertyDTO(property, { totalRooms }), rooms: roomTypes.map(toRoomTypeDTO) },
    });
  } catch (error) { next(error); }
});

// POST /properties — create a listing (pending until an admin approves it)
router.post('/', authenticate, authorize('provider', 'admin'), validate(createPropertyDto), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as CreateInput;
    const columns = toColumns(input) as Prisma.PropertyCreateInput;
    const property = await prisma.property.create({
      data: {
        ...columns,
        slug: slugify(input.name),
        timezone: input.timezone,
        host: { connect: { id: req.user!.userId } },
        images: { create: input.images.map((url, position) => ({ url, position })) },
        amenities: { create: await amenityLinks(input.amenities) },
      } as Prisma.PropertyCreateInput,
      include: propertyInclude,
    });
    res.status(StatusCodes.CREATED).json({ success: true, data: { property: toPropertyDTO(property, { totalRooms: 0 }) } });
  } catch (error) { next(error); }
});

// PUT/PATCH /properties/:id — update allowed fields (owner or admin)
const updateProperty = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const input = req.body as UpdateInput;
    const existing = await prisma.property.findFirst({
      where: { id, ...(req.user!.role !== 'admin' && { hostId: req.user!.userId }) },
      select: { id: true },
    });
    if (!existing) throw new NotFoundError('Property');

    const links = input.amenities ? await amenityLinks(input.amenities) : null;
    const property = await prisma.$transaction(async (tx) => {
      if (input.images) {
        await tx.propertyImage.deleteMany({ where: { propertyId: id } });
        await tx.propertyImage.createMany({ data: input.images.map((url, position) => ({ propertyId: id, url, position })) });
      }
      if (links) {
        await tx.propertyAmenity.deleteMany({ where: { propertyId: id } });
        await tx.propertyAmenity.createMany({ data: links.map((l) => ({ propertyId: id, ...l })) });
      }
      return tx.property.update({ where: { id }, data: toColumns(input), include: propertyInclude });
    });
    res.status(StatusCodes.OK).json({ success: true, data: { property: toPropertyDTO(property) } });
  } catch (error) { next(error); }
};
router.put('/:id', authenticate, authorize('provider', 'admin'), validate(updatePropertyDto), updateProperty);
router.patch('/:id', authenticate, authorize('provider', 'admin'), validate(updatePropertyDto), updateProperty);

export default router;

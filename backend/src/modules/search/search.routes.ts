import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma, Prisma } from '../../lib/prisma';
import { propertyInclude, toPropertyDTO } from '../property/property.mapper';
import { availabilityService } from '../inventory/availability.service';
import { getRedisClient } from '../../config/redis';
import { validate } from '../../core/middleware/validate';
import { optionalAuth } from '../../core/middleware/auth';
import { NotFoundError } from '../../core/errors';
import { uuid, ymd } from '../../core/utils/validators';
import { StatusCodes } from 'http-status-codes';

const router = Router();

const PROPERTY_TYPES = ['hotel', 'transit_room', 'coworking', 'nap_pod', 'lounge', 'capsule_hotel', 'meeting_room', 'short_stay_apartment'] as const;

const searchQueryDto = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radius: z.coerce.number().min(0.5).max(100).default(10), // km
  type: z.enum(PROPERTY_TYPES).optional(),
  minPrice: z.coerce.number().min(0).optional(), // rupees
  maxPrice: z.coerce.number().min(0).optional(),
  amenities: z.string().max(500).optional(), // comma-separated codes
  rating: z.coerce.number().min(0).max(5).optional(),
  sortBy: z.enum(['distance', 'price_low', 'price_high', 'rating']).default('distance'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  city: z.string().trim().max(100).optional(),
  q: z.string().trim().max(200).optional(),
});

/** Properties within `radiusKm` of a point (haversine), nearest first. */
const nearby = async (lat: number, lng: number, radiusKm: number): Promise<Map<string, number>> => {
  const latDelta = radiusKm / 111.0;
  const lngDelta = radiusKm / (111.0 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
  const rows = await prisma.$queryRaw<{ id: string; distance: number }[]>`
    SELECT id, distance FROM (
      SELECT id, 2 * 6371000 * asin(sqrt(
        power(sin(radians(latitude - ${lat}) / 2), 2) +
        cos(radians(${lat})) * cos(radians(latitude)) * power(sin(radians(longitude - ${lng}) / 2), 2)
      )) AS distance
      FROM properties
      WHERE status = 'active'
        AND latitude BETWEEN ${lat - latDelta} AND ${lat + latDelta}
        AND longitude BETWEEN ${lng - lngDelta} AND ${lng + lngDelta}
    ) d
    WHERE distance <= ${radiusKm * 1000}
    ORDER BY distance`;
  return new Map(rows.map((r) => [r.id, Math.round(Number(r.distance))]));
};

// GET /search — properties by location, filters and text (results cached briefly in Redis)
router.get('/', optionalAuth, validate(searchQueryDto, 'query'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = req.query as unknown as z.infer<typeof searchQueryDto>;
    const redis = getRedisClient();
    const cacheKey = `search:${JSON.stringify(q)}`;
    if (redis) {
      const cached = await redis.get(cacheKey);
      if (cached) {
        res.status(StatusCodes.OK).json({ success: true, data: JSON.parse(cached), _cached: true });
        return;
      }
    }

    const distances = q.lat !== undefined && q.lng !== undefined ? await nearby(q.lat, q.lng, q.radius) : null;
    const amenityCodes = q.amenities?.split(',').map((a) => a.trim()).filter(Boolean) ?? [];

    // Prisma parameterises `contains`, so user text is never interpreted as a pattern
    const where: Prisma.PropertyWhereInput = {
      status: 'active',
      ...(distances && { id: { in: [...distances.keys()] } }),
      ...(q.type && { type: q.type }),
      ...(q.city && { city: { contains: q.city, mode: 'insensitive' } }),
      ...(q.minPrice !== undefined && { priceMinPaise: { gte: Math.round(q.minPrice * 100) } }),
      ...(q.maxPrice !== undefined && { priceMaxPaise: { lte: Math.round(q.maxPrice * 100) } }),
      ...(q.rating !== undefined && { ratingAverage: { gte: q.rating } }),
      ...(amenityCodes.length > 0 && { AND: amenityCodes.map((code) => ({ amenities: { some: { amenity: { code } } } })) }),
      ...(q.q && {
        OR: [
          { name: { contains: q.q, mode: 'insensitive' } },
          { description: { contains: q.q, mode: 'insensitive' } },
          { addressLine: { contains: q.q, mode: 'insensitive' } },
          { city: { contains: q.q, mode: 'insensitive' } },
          { state: { contains: q.q, mode: 'insensitive' } },
        ],
      }),
    };

    const orderBy: Prisma.PropertyOrderByWithRelationInput[] =
      q.sortBy === 'price_low' ? [{ priceMinPaise: 'asc' }]
        : q.sortBy === 'price_high' ? [{ priceMaxPaise: 'desc' }]
          : [{ ratingAverage: 'desc' }, { featured: 'desc' }];
    const byDistance = distances !== null && q.sortBy === 'distance';

    const [rows, total] = await Promise.all([
      prisma.property.findMany({
        where,
        include: propertyInclude,
        orderBy,
        ...(!byDistance && { skip: (q.page - 1) * q.limit, take: q.limit }),
      }),
      prisma.property.count({ where }),
    ]);

    let results = rows;
    if (byDistance) {
      results = [...rows].sort((a, b) => distances!.get(a.id)! - distances!.get(b.id)!).slice((q.page - 1) * q.limit, q.page * q.limit);
    }

    const data = {
      properties: results.map((p) => {
        const dto = toPropertyDTO(p, { distance: distances?.get(p.id) });
        return { ...dto, images: dto.images.slice(0, 1) };
      }),
      pagination: { page: q.page, limit: q.limit, total, pages: Math.ceil(total / q.limit) },
    };
    if (redis) await redis.setex(cacheKey, 30, JSON.stringify(data));
    res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) { next(error); }
});

const slotsQuery = z.object({
  roomId: uuid,                  // room type id
  propertyId: uuid.optional(),   // accepted for compatibility; must match the room's property
  date: ymd.optional(),          // property-local day; defaults to today
});

// GET /search/slots — one room type's hour-by-hour availability for a day (display aid only;
// the hold re-checks inside a locking transaction)
router.get('/slots', optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = slotsQuery.parse(req.query);
    if (q.propertyId) {
      const match = await prisma.roomType.findFirst({ where: { id: q.roomId, propertyId: q.propertyId }, select: { id: true } });
      if (!match) throw new NotFoundError('Room');
    }
    res.status(StatusCodes.OK).json({ success: true, data: await availabilityService.daySlots(q.roomId, q.date) });
  } catch (error) { next(error); }
});

export default router;

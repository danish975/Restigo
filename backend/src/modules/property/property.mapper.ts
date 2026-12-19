import { Prisma } from '../../lib/prisma';

/**
 * API shapes for properties and room types. They keep the field names the Next.js frontend
 * already uses (location, priceRange, rating, operatingHours, amenity codes, image URLs);
 * ids are PostgreSQL UUIDs exposed as `id`.
 */

export const minutesToHHMM = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export const hhmmToMinutes = (value: string): number => {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
};

export const propertyInclude = {
  images: { orderBy: { position: 'asc' } },
  amenities: { include: { amenity: true } },
} satisfies Prisma.PropertyInclude;

export type PropertyWithRelations = Prisma.PropertyGetPayload<{ include: typeof propertyInclude }>;

export const toPropertyDTO = (p: PropertyWithRelations, extra: { totalRooms?: number; distance?: number } = {}) => ({
  id: p.id,
  providerId: p.hostId,
  name: p.name,
  slug: p.slug,
  description: p.description,
  type: p.type,
  payAtHotel: p.payAtHotel,
  images: p.images.map((i) => i.url),
  location: {
    type: 'Point' as const,
    coordinates: [p.longitude, p.latitude] as [number, number],
    address: p.addressLine,
    city: p.city,
    state: p.state,
    country: p.country,
    zipCode: p.zipCode,
    landmark: p.landmark,
  },
  amenities: p.amenities.map((a) => a.amenity.code).sort(),
  policies: {
    cancellationPolicy: p.cancellationPolicy,
    minBookingHours: p.minBookingHours,
    maxBookingHours: p.maxBookingHours,
    turnoverMinutes: p.turnoverMinutes,
    allowPets: p.allowPets,
    smokingAllowed: p.smokingAllowed,
  },
  contact: { phone: p.contactPhone, email: p.contactEmail, website: p.website },
  rating: { average: p.ratingAverage, count: p.ratingCount },
  priceRange: { min: p.priceMinPaise / 100, max: p.priceMaxPaise / 100, currency: p.currency },
  operatingHours: {
    open: minutesToHHMM(p.openMinute),
    close: minutesToHHMM(p.closeMinute === 1440 ? 1439 : p.closeMinute),
    is24Hours: p.is24Hours,
    closedDays: p.closedDays,
  },
  timezone: p.timezone,
  status: p.status,
  isVerified: p.isVerified,
  featured: p.featured,
  moderation: { reviewedAt: p.reviewedAt, rejectionReason: p.rejectionReason },
  ...(extra.totalRooms !== undefined && { totalRooms: extra.totalRooms }),
  ...(extra.distance !== undefined && { distance: extra.distance }),
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

export const roomTypeInclude = {
  _count: { select: { units: { where: { status: 'active' } } } },
} satisfies Prisma.RoomTypeInclude;

export type RoomTypeWithCount = Prisma.RoomTypeGetPayload<{ include: typeof roomTypeInclude }>;

/** A room type, shaped like the old `Room` document (basePrice in rupees for display). */
export const toRoomTypeDTO = (r: RoomTypeWithCount) => ({
  id: r.id,
  propertyId: r.propertyId,
  name: r.name,
  type: r.category,
  description: r.description,
  images: r.images,
  amenities: r.amenities,
  capacity: { adults: r.capacityAdults, children: r.capacityChildren },
  basePrice: r.basePricePaise / 100,
  basePricePaise: r.basePricePaise,
  currency: r.currency,
  size: r.sizeValue != null ? { value: r.sizeValue, unit: r.sizeUnit ?? 'sqft' } : undefined,
  bedConfiguration: r.bedConfiguration,
  unitCount: r._count.units,
  isActive: r.isActive,
});

/**
 * Development seed (idempotent: safe to run repeatedly — everything is upserted by a natural key).
 *
 *   npx prisma db seed      (or: npm run seed)
 *
 * Passwords come from SEED_ADMIN_PASSWORD, SEED_HOST_PASSWORD and SEED_CUSTOMER_PASSWORD.
 * Refuses to run when NODE_ENV=production. Creates no payment records: the sample reviews are
 * attached to past "completed" stays marked metadata.seed = true.
 */
import 'dotenv/config';
import crypto from 'crypto';
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/modules/auth/password';
import { pricingService } from '../src/modules/pricing/pricing.service';
import type { PropertyType, RoomCategory, CancellationPolicy } from '../src/generated/prisma/client';
import { addDays, zonedDateString, zonedToUtc } from '../src/core/utils/time';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed a production database.');
  process.exit(1);
}

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value || value.length < 8) {
    console.error(`Set ${name} (at least 8 characters) in backend/.env before seeding. See .env.example.`);
    process.exit(1);
  }
  return value;
};

const IMAGES: Record<string, string[]> = {
  hotel: [
    'https://images.unsplash.com/photo-1566073771259-6a8506099945?w=800&q=80',
    'https://images.unsplash.com/photo-1582719478250-c89cae4dc85b?w=800&q=80',
    'https://images.unsplash.com/photo-1590490360182-c33d57733427?w=800&q=80',
  ],
  coworking: [
    'https://images.unsplash.com/photo-1527192491265-7e15c55b1ed2?w=800&q=80',
    'https://images.unsplash.com/photo-1497366754035-f200968a6e72?w=800&q=80',
  ],
  nap_pod: [
    'https://images.unsplash.com/photo-1540518614846-7eded433c457?w=800&q=80',
    'https://images.unsplash.com/photo-1555854877-bab0e564b8d5?w=800&q=80',
  ],
  lounge: [
    'https://images.unsplash.com/photo-1497366216548-37526070297c?w=800&q=80',
    'https://images.unsplash.com/photo-1540541338287-41700207dee6?w=800&q=80',
  ],
  meeting_room: [
    'https://images.unsplash.com/photo-1531973576160-7125cd663d86?w=800&q=80',
    'https://images.unsplash.com/photo-1556761175-4b46a572b786?w=800&q=80',
  ],
  transit_room: [
    'https://images.unsplash.com/photo-1578683010236-d716f9a3f461?w=800&q=80',
    'https://images.unsplash.com/photo-1520250497591-112f2f40a3f4?w=800&q=80',
  ],
  capsule_hotel: [
    'https://images.unsplash.com/photo-1605346576608-92f1346b67d6?w=800&q=80',
    'https://images.unsplash.com/photo-1555854877-bab0e564b8d5?w=800&q=80',
  ],
};

interface RoomSeed {
  name: string;
  category: RoomCategory;
  pricePerHour: number; // rupees
  adults: number;
  children?: number;
  units: string[];
  sizeSqft?: number;
  bed?: string;
}

interface PropertySeed {
  slug: string;
  host: 0 | 1;
  name: string;
  type: PropertyType;
  description: string;
  city: string;
  state: string;
  country: string;
  address: string;
  lat: number;
  lng: number;
  timezone: string;
  is24Hours: boolean;
  open?: number; // local hour
  close?: number;
  policy: CancellationPolicy;
  minHours: number;
  maxHours: number;
  turnoverMinutes?: number;
  payAtHotel?: boolean;
  featured?: boolean;
  amenities: string[];
  rooms: RoomSeed[];
}

const PROPERTIES: PropertySeed[] = [
  {
    slug: 'grand-meridian-mumbai', host: 0, name: 'Grand Meridian Hotel', type: 'hotel', featured: true,
    description: 'Business hotel near the airport with soundproofed rooms, fast Wi-Fi and 24-hour check-in for short stays between flights and meetings.',
    city: 'Mumbai', state: 'Maharashtra', country: 'India', address: '12 Sahar Road, Andheri East', lat: 19.0990, lng: 72.8656,
    timezone: 'Asia/Kolkata', is24Hours: true, policy: 'moderate', minHours: 2, maxHours: 24, turnoverMinutes: 30,
    amenities: ['wifi', 'ac', 'tv', 'room_service', 'shower', 'parking', 'restaurant'],
    rooms: [
      { name: 'Deluxe King', category: 'deluxe', pricePerHour: 899, adults: 2, children: 1, units: ['301', '302', '303'], sizeSqft: 320, bed: '1 King' },
      { name: 'Executive Suite', category: 'suite', pricePerHour: 1499, adults: 3, children: 1, units: ['501', '502'], sizeSqft: 540, bed: '1 King + sofa bed' },
    ],
  },
  {
    slug: 'skyline-suites-bangalore', host: 0, name: 'Skyline Suites', type: 'hotel', featured: true,
    description: 'Modern suites in the tech corridor with workstations and a rooftop café. Book a few hours to rest, freshen up or take calls in quiet.',
    city: 'Bangalore', state: 'Karnataka', country: 'India', address: '88 Outer Ring Road, Bellandur', lat: 12.9256, lng: 77.6762,
    timezone: 'Asia/Kolkata', is24Hours: true, policy: 'flexible', minHours: 1, maxHours: 24,
    amenities: ['wifi', 'ac', 'tv', 'coffee_machine', 'gym', 'shower', 'power_outlets'],
    rooms: [
      { name: 'Studio', category: 'standard', pricePerHour: 599, adults: 2, units: ['S1', 'S2', 'S3', 'S4'], sizeSqft: 260, bed: '1 Queen' },
      { name: 'Work Suite', category: 'suite', pricePerHour: 1099, adults: 2, units: ['W1', 'W2'], sizeSqft: 420, bed: '1 King' },
    ],
  },
  {
    slug: 'coastal-crown-goa', host: 1, name: 'Coastal Crown Goa', type: 'hotel',
    description: 'A relaxed coastal stay in Candolim with a pool, restaurant and flexible hourly check-in for beach days and short escapes.',
    city: 'Goa', state: 'Goa', country: 'India', address: 'Candolim Beach Road, Candolim', lat: 15.5160, lng: 73.7620,
    timezone: 'Asia/Kolkata', is24Hours: true, policy: 'flexible', minHours: 2, maxHours: 24,
    amenities: ['wifi', 'ac', 'pool', 'restaurant', 'parking', 'shower'],
    rooms: [{ name: 'Garden Deluxe', category: 'deluxe', pricePerHour: 749, adults: 2, units: ['G1', 'G2', 'G3'] }],
  },
  {
    slug: 'lakeview-grand-udaipur', host: 0, name: 'Lakeview Grand Udaipur', type: 'hotel', featured: true,
    description: 'A boutique city hotel close to Lake Pichola, with quiet rooms, room service and easy check-in for a few restful hours.',
    city: 'Udaipur', state: 'Rajasthan', country: 'India', address: 'Lake Pichola Road, Pichola', lat: 24.5760, lng: 73.6830,
    timezone: 'Asia/Kolkata', is24Hours: true, policy: 'moderate', minHours: 2, maxHours: 24,
    amenities: ['wifi', 'ac', 'tv', 'room_service', 'restaurant', 'shower'],
    rooms: [{ name: 'City View Room', category: 'standard', pricePerHour: 699, adults: 2, units: ['201', '202', '203'] }],
  },
  {
    slug: 'garden-city-retreat-hyderabad', host: 1, name: 'Garden City Retreat', type: 'hotel',
    description: 'A calm business stay in Hyderabad with comfortable rooms, reliable Wi-Fi and flexible bookings near HITEC City.',
    city: 'Hyderabad', state: 'Telangana', country: 'India', address: 'HITEC City Road, Madhapur', lat: 17.4480, lng: 78.3910,
    timezone: 'Asia/Kolkata', is24Hours: true, policy: 'flexible', minHours: 1, maxHours: 24,
    amenities: ['wifi', 'ac', 'tv', 'coffee_machine', 'gym', 'parking'],
    rooms: [{ name: 'Comfort King', category: 'deluxe', pricePerHour: 649, adults: 2, units: ['401', '402', '403'] }],
  },
  {
    slug: 'dreampod-delhi-airport', host: 1, name: 'DreamPod Airport Lounge', type: 'nap_pod',
    description: 'Private sleep pods a short walk from Terminal 3. Lockers, showers and blackout pods for a proper rest during a layover.',
    city: 'Delhi', state: 'Delhi', country: 'India', address: 'Aerocity, Terminal 3 Road', lat: 28.5562, lng: 77.1000,
    timezone: 'Asia/Kolkata', is24Hours: true, policy: 'flexible', minHours: 1, maxHours: 8,
    amenities: ['wifi', 'ac', 'locker', 'shower', 'quiet_zone', 'power_outlets'],
    rooms: [
      { name: 'Single Pod', category: 'pod', pricePerHour: 249, adults: 1, units: ['P01', 'P02', 'P03', 'P04', 'P05', 'P06'] },
      { name: 'Double Pod', category: 'pod', pricePerHour: 399, adults: 2, units: ['D01', 'D02'] },
    ],
  },
  {
    slug: 'workhub-pune', host: 1, name: 'WorkHub Coworking', type: 'coworking',
    description: 'Hot desks and private offices by the hour with ergonomic chairs, printing and unlimited coffee.',
    city: 'Pune', state: 'Maharashtra', country: 'India', address: '5 Baner Road, Baner', lat: 18.5590, lng: 73.7868,
    timezone: 'Asia/Kolkata', is24Hours: false, open: 8, close: 22, policy: 'flexible', minHours: 1, maxHours: 12,
    amenities: ['wifi', 'ac', 'printer', 'coffee_machine', 'whiteboard', 'power_outlets', 'phone_booth'],
    rooms: [
      { name: 'Hot Desk', category: 'desk', pricePerHour: 99, adults: 1, units: ['HD1', 'HD2', 'HD3', 'HD4', 'HD5'] },
      { name: 'Private Office (4)', category: 'private_office', pricePerHour: 499, adults: 4, units: ['PO-A', 'PO-B'] },
    ],
  },
  {
    slug: 'boardroom-hyderabad', host: 0, name: 'Boardroom Hitech City', type: 'meeting_room',
    description: 'Meeting rooms with projectors and video-conference kits for interviews, workshops and client pitches.',
    city: 'Hyderabad', state: 'Telangana', country: 'India', address: '21 Hitech City Main Road, Madhapur', lat: 17.4474, lng: 78.3762,
    timezone: 'Asia/Kolkata', is24Hours: false, open: 7, close: 21, policy: 'strict', minHours: 1, maxHours: 8,
    amenities: ['wifi', 'ac', 'projector', 'whiteboard', 'coffee_machine', 'conference_room'],
    rooms: [
      { name: 'Huddle Room (6)', category: 'meeting_room', pricePerHour: 699, adults: 6, units: ['H1', 'H2'] },
      { name: 'Boardroom (12)', category: 'meeting_room', pricePerHour: 1299, adults: 12, units: ['B1'] },
    ],
  },
  {
    slug: 'transit-rest-chennai', host: 1, name: 'Transit Rest Central', type: 'transit_room',
    description: 'Clean rest rooms opposite Chennai Central for travellers between trains. Hourly showers and luggage storage.',
    city: 'Chennai', state: 'Tamil Nadu', country: 'India', address: '3 Poonamallee High Road, Park Town', lat: 13.0827, lng: 80.2750,
    timezone: 'Asia/Kolkata', is24Hours: true, policy: 'moderate', minHours: 1, maxHours: 12,
    amenities: ['wifi', 'ac', 'shower', 'locker', 'tv'],
    rooms: [
      { name: 'Standard Room', category: 'standard', pricePerHour: 349, adults: 2, units: ['101', '102', '103', '104'] },
    ],
  },
  {
    slug: 'capsule-inn-singapore', host: 1, name: 'Capsule Inn Changi', type: 'capsule_hotel',
    description: 'Compact capsules near Changi Airport with reading lights, USB charging and shared shower lounges.',
    city: 'Singapore', state: 'Singapore', country: 'Singapore', address: '60 Airport Boulevard', lat: 1.3644, lng: 103.9915,
    timezone: 'Asia/Singapore', is24Hours: true, policy: 'flexible', minHours: 1, maxHours: 10,
    amenities: ['wifi', 'ac', 'locker', 'shower', 'quiet_zone'],
    rooms: [
      { name: 'Capsule', category: 'capsule', pricePerHour: 450, adults: 1, units: ['C1', 'C2', 'C3', 'C4'] },
    ],
  },
  {
    slug: 'harbor-lounge-dubai', host: 0, name: 'Harbor Business Lounge', type: 'lounge',
    description: 'A quiet members-style lounge in the marina with reclining seats, showers and a business centre.',
    city: 'Dubai', state: 'Dubai', country: 'UAE', address: 'Marina Walk, Dubai Marina', lat: 25.0805, lng: 55.1403,
    timezone: 'Asia/Dubai', is24Hours: false, open: 6, close: 24, policy: 'moderate', minHours: 1, maxHours: 6,
    amenities: ['wifi', 'ac', 'shower', 'business_center', 'coffee_machine', 'bar'],
    rooms: [
      { name: 'Lounge Seat', category: 'lounge_seat', pricePerHour: 299, adults: 1, units: ['L1', 'L2', 'L3', 'L4', 'L5'] },
    ],
  },
];

// Fictional catalog listings for local development and screenshots. These are
// intentionally labelled as sample properties in their descriptions; they do
// not represent real hotel inventory or live availability.
const SAMPLE_HOTEL_CITIES = [
  { city: 'Mumbai', state: 'Maharashtra', center: [19.076, 72.878] as const, areas: ['Bandra West', 'Andheri East', 'Powai', 'Lower Parel', 'Juhu', 'Fort'] },
  { city: 'Delhi', state: 'Delhi', center: [28.614, 77.209] as const, areas: ['Aerocity', 'Connaught Place', 'Karol Bagh', 'Saket', 'Dwarka', 'Paharganj'] },
  { city: 'Bangalore', state: 'Karnataka', center: [12.972, 77.595] as const, areas: ['Indiranagar', 'Whitefield', 'Koramangala', 'MG Road', 'Hebbal', 'Electronic City'] },
  { city: 'Chandigarh', state: 'Chandigarh', center: [30.734, 76.779] as const, areas: ['Sector 17', 'Sector 22', 'Sector 35', 'Industrial Area', 'Mohali', 'Panchkula'] },
  { city: 'Goa', state: 'Goa', center: [15.490, 73.827] as const, areas: ['Candolim', 'Calangute', 'Panaji', 'Baga', 'Margao', 'Anjuna'] },
  { city: 'Jaipur', state: 'Rajasthan', center: [26.913, 75.787] as const, areas: ['C-Scheme', 'Malviya Nagar', 'MI Road', 'Vaishali Nagar', 'Tonk Road', 'Civil Lines'] },
  { city: 'Hyderabad', state: 'Telangana', center: [17.448, 78.391] as const, areas: ['HITEC City', 'Banjara Hills', 'Gachibowli', 'Jubilee Hills', 'Begumpet', 'Madhapur'] },
  { city: 'Chennai', state: 'Tamil Nadu', center: [13.083, 80.270] as const, areas: ['T Nagar', 'Nungambakkam', 'Guindy', 'OMR', 'Egmore', 'Velachery'] },
  { city: 'Pune', state: 'Maharashtra', center: [18.520, 73.856] as const, areas: ['Koregaon Park', 'Hinjawadi', 'Baner', 'Viman Nagar', 'Shivajinagar', 'Kalyani Nagar'] },
  { city: 'Ahmedabad', state: 'Gujarat', center: [23.023, 72.571] as const, areas: ['Navrangpura', 'Satellite', 'SG Highway', 'Prahlad Nagar', 'Maninagar', 'Ashram Road'] },
];
const SAMPLE_HOTEL_NAMES = ['Harbour House', 'Cityline Suites', 'The Palm Court', 'Meridian Rooms', 'Cedar Park Hotel', 'Blue Door Residency'];
const SAMPLE_HOTELS: PropertySeed[] = SAMPLE_HOTEL_CITIES.flatMap((place, cityIndex) =>
  place.areas.map((area, areaIndex) => {
    const number = cityIndex * place.areas.length + areaIndex + 1;
    const slug = `sample-${place.city.toLowerCase()}-${area.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${areaIndex + 1}`;
    const [lat, lng] = place.center;
    const price = 499 + ((number * 137) % 1100);
    return {
      slug,
      host: (number % 2) as 0 | 1,
      name: `${SAMPLE_HOTEL_NAMES[areaIndex]} ${place.city}`,
      type: 'hotel' as const,
      description: `Sample Restigo hotel listing in ${area}, ${place.city}. Comfortable private rooms, flexible hourly check-in and a convenient base for work or a short city stay. Demo listing with sample pricing; availability is not live.`,
      city: place.city,
      state: place.state,
      country: 'India',
      address: `${10 + areaIndex * 7}, ${area}, ${place.city}`,
      lat: lat + (areaIndex - 2.5) * 0.009,
      lng: lng + (areaIndex - 2.5) * 0.009,
      timezone: 'Asia/Kolkata',
      is24Hours: true,
      policy: 'flexible' as const,
      minHours: 2,
      maxHours: 24,
      amenities: ['wifi', 'ac', 'tv', 'shower', ...(areaIndex % 2 === 0 ? ['parking'] : ['coffee_machine'])],
      rooms: [{ name: 'Sample Deluxe Room', category: 'deluxe' as const, pricePerHour: price, adults: 2, children: 1, units: ['101', '102', '201'] }],
    };
  }),
);
PROPERTIES.push(...SAMPLE_HOTELS);

const REVIEWS: Array<{ slug: string; guest: 0 | 1 | 2; rating: number; title: string; comment: string }> = [
  { slug: 'grand-meridian-mumbai', guest: 0, rating: 5, title: 'Perfect between flights', comment: 'Checked in at 6am after a red-eye, slept four hours and showered before my meeting. Quiet and spotless.' },
  { slug: 'grand-meridian-mumbai', guest: 1, rating: 4, title: 'Good value for a few hours', comment: 'Comfortable room and fast Wi-Fi. Room service was a little slow but the staff were friendly.' },
  { slug: 'dreampod-delhi-airport', guest: 2, rating: 5, title: 'Real sleep on a layover', comment: 'The pod was dark and quiet, the shower was clean, and it is a short walk from T3. Will book again.' },
  { slug: 'workhub-pune', guest: 0, rating: 4, title: 'Productive afternoon', comment: 'Desk was comfortable and the coffee is good. Can get busy around lunch so book early.' },
];

const minutes = (hour: number) => hour * 60;

async function main() {
  const [adminPw, hostPw, customerPw] = [requireEnv('SEED_ADMIN_PASSWORD'), requireEnv('SEED_HOST_PASSWORD'), requireEnv('SEED_CUSTOMER_PASSWORD')];

  const upsertUser = async (email: string, firstName: string, lastName: string, role: 'user' | 'provider' | 'admin', password: string) =>
    prisma.user.upsert({
      where: { email },
      create: { email, firstName, lastName, role, passwordHash: await hashPassword(password), isEmailVerified: true },
      update: { firstName, lastName, role, passwordHash: await hashPassword(password), isActive: true },
    });

  await upsertUser('admin@restigo.app', 'Ada', 'Admin', 'admin', adminPw);
  const hosts = [
    await upsertUser('host1@restigo.app', 'Harish', 'Mehta', 'provider', hostPw),
    await upsertUser('host2@restigo.app', 'Nisha', 'Rao', 'provider', hostPw),
  ];
  const customers = [
    await upsertUser('guest1@restigo.app', 'Arjun', 'Kapoor', 'user', customerPw),
    await upsertUser('guest2@restigo.app', 'Priya', 'Sharma', 'user', customerPw),
    await upsertUser('guest3@restigo.app', 'Rahul', 'Iyer', 'user', customerPw),
  ];

  const amenityIds = new Map((await prisma.amenity.findMany()).map((a) => [a.code, a.id]));

  for (const seed of PROPERTIES) {
    const prices = seed.rooms.map((r) => Math.round(r.pricePerHour * 100));
    const columns = {
      hostId: hosts[seed.host].id,
      name: seed.name,
      description: seed.description,
      type: seed.type,
      addressLine: seed.address,
      city: seed.city,
      state: seed.state,
      country: seed.country,
      latitude: seed.lat,
      longitude: seed.lng,
      timezone: seed.timezone,
      cancellationPolicy: seed.policy,
      minBookingHours: seed.minHours,
      maxBookingHours: seed.maxHours,
      turnoverMinutes: seed.turnoverMinutes ?? 0,
      payAtHotel: seed.payAtHotel ?? seed.type === 'hotel',
      contactPhone: '+91 80000 00000',
      contactEmail: `stay@${seed.slug.split('-')[0]}.example`,
      priceMinPaise: Math.min(...prices),
      priceMaxPaise: Math.max(...prices),
      is24Hours: seed.is24Hours,
      openMinute: seed.is24Hours ? 0 : minutes(seed.open!),
      closeMinute: seed.is24Hours ? 1440 : minutes(seed.close!),
      status: 'active' as const,
      isVerified: true,
      featured: seed.featured ?? false,
    };
    const property = await prisma.property.upsert({ where: { slug: seed.slug }, create: { slug: seed.slug, ...columns }, update: columns });

    await prisma.$transaction([
      prisma.propertyImage.deleteMany({ where: { propertyId: property.id } }),
      prisma.propertyImage.createMany({ data: (IMAGES[seed.type] ?? IMAGES.hotel).map((url, position) => ({ propertyId: property.id, url, position })) }),
      prisma.propertyAmenity.deleteMany({ where: { propertyId: property.id } }),
      prisma.propertyAmenity.createMany({ data: seed.amenities.map((code) => ({ propertyId: property.id, amenityId: amenityIds.get(code)! })) }),
    ]);

    for (const room of seed.rooms) {
      const roomColumns = {
        category: room.category,
        description: `${room.name} at ${seed.name}.`,
        images: (IMAGES[seed.type] ?? IMAGES.hotel).slice(0, 1),
        capacityAdults: room.adults,
        capacityChildren: room.children ?? 0,
        basePricePaise: Math.round(room.pricePerHour * 100),
        sizeValue: room.sizeSqft,
        sizeUnit: room.sizeSqft ? 'sqft' : undefined,
        bedConfiguration: room.bed,
        isActive: true,
      };
      const roomType = await prisma.roomType.upsert({
        where: { propertyId_name: { propertyId: property.id, name: room.name } },
        create: { propertyId: property.id, name: room.name, ...roomColumns },
        update: roomColumns,
      });
      for (const roomNumber of room.units) {
        await prisma.roomUnit.upsert({
          where: { roomTypeId_roomNumber: { roomTypeId: roomType.id, roomNumber } },
          create: { roomTypeId: roomType.id, roomNumber },
          update: { status: 'active' },
        });
      }

      // Pricing rules: weekend premium everywhere; night saver for 24-hour properties
      const base = Math.round(room.pricePerHour * 100);
      const rules = [
        { name: 'Weekend', daysOfWeek: [0, 6], hourlyPricePaise: Math.round(base * 1.2), priority: 10, startMinute: null, endMinute: null },
        ...(seed.is24Hours
          ? [{ name: 'Night saver', daysOfWeek: [] as number[], hourlyPricePaise: Math.round(base * 0.75), priority: 20, startMinute: 0, endMinute: 360 }]
          : []),
      ];
      for (const rule of rules) {
        await prisma.pricingRule.upsert({
          where: { roomTypeId_name: { roomTypeId: roomType.id, name: rule.name } },
          create: { roomTypeId: roomType.id, ...rule },
          update: { ...rule, isActive: true },
        });
      }
    }
  }

  // Sample reviews, each tied to a past completed stay (no payment records are created)
  for (const [i, review] of REVIEWS.entries()) {
    const property = await prisma.property.findUniqueOrThrow({ where: { slug: review.slug } });
    const roomType = await prisma.roomType.findFirstOrThrow({ where: { propertyId: property.id }, include: { units: true, property: true, pricingRules: true } });
    const guest = customers[review.guest];
    const day = addDays(zonedDateString(new Date(), property.timezone), -(7 + i));
    const startHour = property.is24Hours ? 10 : Math.ceil(property.openMinute / 60) + 1;
    const startsAt = zonedToUtc(day, `${String(startHour).padStart(2, '0')}:00`, property.timezone);
    const hours = Math.max(property.minBookingHours, 2);
    const endsAt = new Date(startsAt.getTime() + hours * 3_600_000);
    const pricing = pricingService.buildSnapshot({ ...roomType, pricingRules: roomType.pricingRules }, startsAt, hours);
    const idempotencyKey = `seed:review:${review.slug}:${guest.email}`;

    const booking = await prisma.booking.upsert({
      where: { idempotencyKey },
      update: {},
      create: {
        bookingCode: `RST-${crypto.createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 10).toUpperCase()}`,
        userId: guest.id, propertyId: property.id, roomTypeId: roomType.id, roomUnitId: roomType.units[0].id,
        status: 'completed', startsAt, endsAt, occupiedUntil: endsAt, timezone: property.timezone,
        totalDurationMinutes: hours * 60, subtotalPaise: pricing.subtotalPaise, taxesPaise: pricing.taxesPaise,
        totalPaise: pricing.totalPaise, taxRateBps: pricing.taxRateBps, currency: pricing.currency,
        confirmedAt: startsAt, checkedInAt: startsAt, checkedOutAt: endsAt, idempotencyKey,
        metadata: { seed: true },
        priceItems: { create: pricing.items.map((item, position) => ({ position, ...item })) },
      },
    });
    await prisma.review.upsert({
      where: { bookingId: booking.id },
      update: { rating: review.rating, title: review.title, comment: review.comment },
      create: { bookingId: booking.id, userId: guest.id, propertyId: property.id, rating: review.rating, title: review.title, comment: review.comment },
    });
  }

  // Denormalised ratings
  for (const seed of PROPERTIES) {
    const property = await prisma.property.findUniqueOrThrow({ where: { slug: seed.slug } });
    const stats = await prisma.review.aggregate({ where: { propertyId: property.id }, _avg: { rating: true }, _count: true });
    await prisma.property.update({
      where: { id: property.id },
      data: { ratingAverage: Math.round((stats._avg.rating ?? 0) * 10) / 10, ratingCount: stats._count },
    });
  }

  const counts = {
    users: await prisma.user.count(),
    properties: await prisma.property.count(),
    roomTypes: await prisma.roomType.count(),
    roomUnits: await prisma.roomUnit.count(),
    pricingRules: await prisma.pricingRule.count(),
    reviews: await prisma.review.count(),
  };
  console.log('Seed complete:', counts);
  console.log('Logins: admin@restigo.app, host1@restigo.app, host2@restigo.app, guest1..3@restigo.app (passwords from SEED_* env vars)');
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

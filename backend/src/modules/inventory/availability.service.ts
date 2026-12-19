import { prisma, Prisma, Tx } from '../../lib/prisma';
import type { BookingStatus } from '../../generated/prisma/client';
import { pricingService } from '../pricing/pricing.service';
import { BadRequestError, ConflictError, NotFoundError } from '../../core/errors';
import { isExclusionViolation, runInTransaction } from '../../core/utils/transaction';
import { DEFAULT_TIMEZONE, zonedDateString, zonedDayRange, zonedTimeString } from '../../core/utils/time';
import { audit, AuditActor } from '../audit/audit.service';

/** Statuses covered by the bookings_no_overlap exclusion constraint. */
export const ACTIVE_STATUSES: BookingStatus[] = ['held', 'pending_payment', 'confirmed', 'checked_in'];
export const HOLD_STATUSES: BookingStatus[] = ['held', 'pending_payment'];

const HOUR_MS = 3_600_000;

/** Bookings that occupy inventory right now: active ones, ignoring holds that have lapsed. */
export const occupyingBookings = (now: Date): Prisma.BookingWhereInput => ({
  OR: [
    { status: { in: ['confirmed', 'checked_in'] } },
    { status: { in: HOLD_STATUSES }, holdExpiresAt: { gt: now } },
  ],
});

/** Locks the given room-unit rows (FOR UPDATE) in a stable order; returns the ids that exist. */
export const lockUnits = async (tx: Tx, where: { roomTypeId?: string; unitId?: string }): Promise<string[]> => {
  const rows = where.unitId
    ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM room_units WHERE id = ${where.unitId}::uuid AND status = 'active' FOR UPDATE`
    : await tx.$queryRaw<{ id: string }[]>`SELECT id FROM room_units WHERE room_type_id = ${where.roomTypeId}::uuid AND status = 'active' ORDER BY id FOR UPDATE`;
  return rows.map((r) => r.id);
};

/**
 * Moves lapsed holds on the given units to `expired` (plan §5.3: allocation must not depend on
 * the expiry worker running on time). Returns the expired booking ids for follow-up events.
 */
export const expireLapsedHolds = async (tx: Tx, unitIds: string[], now: Date): Promise<string[]> => {
  if (unitIds.length === 0) return [];
  const expired = await tx.booking.updateManyAndReturn({
    where: { roomUnitId: { in: unitIds }, status: { in: HOLD_STATUSES }, holdExpiresAt: { lte: now } },
    data: { status: 'expired', expiredAt: now },
    select: { id: true },
  });
  return expired.map((b) => b.id);
};

/** Units among `unitIds` with no occupying booking and no block overlapping [from, to). */
export const freeUnitIds = async (
  db: Tx | typeof prisma, unitIds: string[], from: Date, to: Date, now: Date, excludeBookingId?: string
): Promise<string[]> => {
  if (unitIds.length === 0) return [];
  const [bookings, blocks] = await Promise.all([
    db.booking.findMany({
      where: {
        roomUnitId: { in: unitIds },
        startsAt: { lt: to },
        occupiedUntil: { gt: from },
        ...occupyingBookings(now),
        ...(excludeBookingId && { id: { not: excludeBookingId } }),
      },
      select: { roomUnitId: true },
    }),
    db.availabilityBlock.findMany({
      where: { roomUnitId: { in: unitIds }, startsAt: { lt: to }, endsAt: { gt: from } },
      select: { roomUnitId: true },
    }),
  ]);
  const taken = new Set([...bookings, ...blocks].map((r) => r.roomUnitId));
  return unitIds.filter((id) => !taken.has(id));
};

export interface DaySlot {
  id: string;            // the slot's start instant; slots are computed, not stored
  startTime: string;     // property-local wall clock
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  durationMinutes: number;
  status: 'available' | 'booked';
  bookable: boolean;
  availableUnits: number;
  basePrice: number;     // rupees, for display
  pricePaise: number;
  currency: string;
}

export class AvailabilityService {
  /**
   * Hour-by-hour availability of a room type on one property-local day. A slot is available
   * when at least one physical unit is free for that hour. Display aid only: the hold
   * re-checks availability inside a locking transaction.
   */
  async daySlots(roomTypeId: string, date?: string): Promise<{ date: string; timezone: string; slots: DaySlot[] }> {
    const ctx = await pricingService.loadContext(roomTypeId);
    const { property } = ctx;
    if (property.status !== 'active') throw new NotFoundError('Property');
    const tz = property.timezone || DEFAULT_TIMEZONE;
    const day = date ?? zonedDateString(new Date(), tz);
    const { start, end } = zonedDayRange(day, tz);
    const now = new Date();

    const dayOfWeek = new Date(`${day}T12:00:00Z`).getUTCDay();
    if (property.closedDays.includes(dayOfWeek) || !ctx.isActive) return { date: day, timezone: tz, slots: [] };

    const openMinute = property.is24Hours ? 0 : property.openMinute;
    const closeMinute = property.is24Hours ? 1440 : property.closeMinute;
    const units = await prisma.roomUnit.findMany({ where: { roomTypeId, status: 'active' }, select: { id: true } });
    const unitIds = units.map((u) => u.id);

    const [bookings, blocks] = await Promise.all([
      prisma.booking.findMany({
        where: { roomUnitId: { in: unitIds }, startsAt: { lt: end }, occupiedUntil: { gt: start }, ...occupyingBookings(now) },
        select: { roomUnitId: true, startsAt: true, occupiedUntil: true },
      }),
      prisma.availabilityBlock.findMany({
        where: { roomUnitId: { in: unitIds }, startsAt: { lt: end }, endsAt: { gt: start } },
        select: { roomUnitId: true, startsAt: true, endsAt: true },
      }),
    ]);
    const busy = [
      ...bookings.map((b) => ({ unit: b.roomUnitId, from: b.startsAt, to: b.occupiedUntil })),
      ...blocks.map((b) => ({ unit: b.roomUnitId, from: b.startsAt, to: b.endsAt })),
    ];

    const slots: DaySlot[] = [];
    for (let m = openMinute; m + 60 <= closeMinute; m += 60) {
      const startsAt = new Date(start.getTime() + m * 60_000);
      // Skip hours that don't exist / repeat on DST transition days
      if (zonedDateString(startsAt, tz) !== day) continue;
      const endsAt = new Date(startsAt.getTime() + HOUR_MS);
      const free = unitIds.filter((u) => !busy.some((b) => b.unit === u && b.from < endsAt && b.to > startsAt)).length;
      const pricePaise = pricingService.hourlyPricePaise(ctx, startsAt);
      slots.push({
        id: startsAt.toISOString(),
        startTime: zonedTimeString(startsAt, tz),
        endTime: m + 60 === 1440 ? '24:00' : zonedTimeString(endsAt, tz),
        startsAt,
        endsAt,
        durationMinutes: 60,
        status: free > 0 ? 'available' : 'booked',
        bookable: free > 0 && startsAt > now,
        availableUnits: free,
        basePrice: pricePaise / 100,
        pricePaise,
        currency: ctx.currency,
      });
    }
    return { date: day, timezone: tz, slots };
  }

  /**
   * Blocks a unit for maintenance/closure. Locks the unit row like the hold path does, so a
   * block and a booking for the same unit can never be created concurrently with an overlap.
   */
  async createBlock(actor: AuditActor & { userId: string; role: string }, input: { roomUnitId: string; startsAt: Date; endsAt: Date; reason: string }) {
    if (!(input.endsAt > input.startsAt)) throw new BadRequestError('endsAt must be after startsAt');
    const unit = await prisma.roomUnit.findFirst({
      where: { id: input.roomUnitId, ...(actor.role !== 'admin' && { roomType: { property: { hostId: actor.userId } } }) },
    });
    if (!unit) throw new NotFoundError('Room unit');

    try {
      const block = await runInTransaction(async (tx) => {
        const now = new Date();
        await tx.$queryRaw`SELECT id FROM room_units WHERE id = ${unit.id}::uuid FOR UPDATE`;
        await expireLapsedHolds(tx, [unit.id], now);
        const conflicts = await tx.booking.findMany({
          where: { roomUnitId: unit.id, startsAt: { lt: input.endsAt }, occupiedUntil: { gt: input.startsAt }, ...occupyingBookings(now) },
          select: { bookingCode: true },
        });
        if (conflicts.length > 0) {
          throw new ConflictError(`This unit has bookings in that period: ${conflicts.map((c) => c.bookingCode).join(', ')}`);
        }
        return tx.availabilityBlock.create({ data: { ...input, roomUnitId: unit.id, createdById: actor.userId } });
      });
      await audit(actor, 'availability_block.create', 'availability_block', block.id, { roomUnitId: unit.id });
      return block;
    } catch (error) {
      if (isExclusionViolation(error)) throw new ConflictError('This unit is already blocked for part of that period');
      throw error;
    }
  }

  async deleteBlock(actor: AuditActor & { userId: string; role: string }, blockId: string) {
    const block = await prisma.availabilityBlock.findFirst({
      where: { id: blockId, ...(actor.role !== 'admin' && { roomUnit: { roomType: { property: { hostId: actor.userId } } } }) },
    });
    if (!block) throw new NotFoundError('Availability block');
    await prisma.availabilityBlock.delete({ where: { id: block.id } });
    await audit(actor, 'availability_block.delete', 'availability_block', block.id, {});
  }
}

export const availabilityService = new AvailabilityService();

import { prisma, Prisma, Tx } from '../../lib/prisma';
import type { PriceItemType } from '../../generated/prisma/client';
import { BadRequestError, ConflictError, NotFoundError } from '../../core/errors';
import { applyBps } from '../../core/utils/money';
import { DEFAULT_TIMEZONE, tzOffsetMinutes, zonedDateString, zonedTimeString } from '../../core/utils/time';
import env from '../../config/environment';

/**
 * Server-side pricing (plan §8.1). A stay is a whole number of hours on one room type; every
 * hour is priced by the highest-priority matching pricing rule, else the room's base price.
 * The result is an immutable, itemised snapshot in integer paise.
 */

export type CancellationPolicy = 'flexible' | 'moderate' | 'strict';

export interface PriceItem {
  type: PriceItemType;
  description: string;
  quantity: number;
  unitAmountPaise: number;
  amountPaise: number;
}

export interface PriceSnapshot {
  items: PriceItem[];
  subtotalPaise: number;
  feesPaise: number;
  taxesPaise: number;
  discountPaise: number;
  totalPaise: number;
  taxRateBps: number;
  currency: string;
}

const contextInclude = {
  property: true,
  pricingRules: { where: { isActive: true } },
} satisfies Prisma.RoomTypeInclude;

export type StayContext = Prisma.RoomTypeGetPayload<{ include: typeof contextInclude }>;

export interface StayRequest {
  roomTypeId: string;
  startsAt: Date;
  endsAt: Date;
  guests: { adults: number; children: number };
}

export interface Quote {
  context: StayContext;
  startsAt: Date;
  endsAt: Date;
  occupiedUntil: Date;   // endsAt + the property's turnover buffer
  timezone: string;
  checkIn: { date: string; time: string };
  checkOut: { date: string; time: string };
  totalDurationMinutes: number;
  pricing: PriceSnapshot;
}

const HOUR_MS = 3_600_000;

const formatRupees = (paise: number) => `₹${(paise / 100).toFixed(2).replace(/\.00$/, '')}`;

/** Local day-of-week (0 = Sunday) and minute-of-day of an instant in `timeZone`. */
const localParts = (instant: Date, timeZone: string) => {
  const local = new Date(instant.getTime() + tzOffsetMinutes(instant, timeZone) * 60_000);
  return {
    date: local.toISOString().slice(0, 10),
    dayOfWeek: local.getUTCDay(),
    minute: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
};

export class PricingService {
  async loadContext(roomTypeId: string, db: Tx | typeof prisma = prisma): Promise<StayContext> {
    const room = await db.roomType.findUnique({ where: { id: roomTypeId }, include: contextInclude });
    if (!room) throw new NotFoundError('Room');
    return room;
  }

  /** Hourly price (paise) at `hourStart` for a room type. */
  hourlyPricePaise(ctx: StayContext, hourStart: Date): number {
    const tz = ctx.property.timezone || DEFAULT_TIMEZONE;
    const { date, dayOfWeek, minute } = localParts(hourStart, tz);
    const matching = ctx.pricingRules.filter((rule) =>
      (rule.daysOfWeek.length === 0 || rule.daysOfWeek.includes(dayOfWeek))
      && (!rule.validFrom || rule.validFrom.toISOString().slice(0, 10) <= date)
      && (!rule.validTo || rule.validTo.toISOString().slice(0, 10) >= date)
      && (rule.startMinute == null || (minute >= rule.startMinute && minute < rule.endMinute!))
    );
    if (matching.length === 0) return ctx.basePricePaise;
    matching.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
    return matching[0].hourlyPricePaise;
  }

  /**
   * Validates a stay against the room and property rules (no availability check) and prices it.
   * Throws a 4xx AppError describing the first problem.
   */
  price(ctx: StayContext, req: Omit<StayRequest, 'roomTypeId'>, now: Date = new Date()): Quote {
    const { property } = ctx;
    const tz = property.timezone || DEFAULT_TIMEZONE;
    if (property.status !== 'active') throw new NotFoundError('Property');
    if (!ctx.isActive) throw new ConflictError('This room is not bookable');

    const { startsAt, endsAt } = req;
    const durationMs = endsAt.getTime() - startsAt.getTime();
    if (!(durationMs > 0)) throw new BadRequestError('Check-out must be after check-in');
    if (durationMs % HOUR_MS !== 0) throw new BadRequestError('Stays are booked in whole hours');
    if (localParts(startsAt, tz).minute % 60 !== 0) throw new BadRequestError('Check-in must be on the hour (property time)');
    if (startsAt <= now) throw new BadRequestError('The selected stay has already started');

    const hours = durationMs / HOUR_MS;
    if (hours < property.minBookingHours) throw new BadRequestError(`Minimum stay at this property is ${property.minBookingHours} hour(s)`);
    if (hours > property.maxBookingHours) throw new BadRequestError(`Maximum stay at this property is ${property.maxBookingHours} hour(s)`);

    if (req.guests.adults > ctx.capacityAdults || req.guests.children > ctx.capacityChildren) {
      throw new BadRequestError(`This room fits ${ctx.capacityAdults} adult(s) and ${ctx.capacityChildren} child(ren)`);
    }

    // Every hour must fall inside opening hours, on a day the property is open
    for (let i = 0; i < hours; i++) {
      const hourStart = new Date(startsAt.getTime() + i * HOUR_MS);
      const { dayOfWeek, minute } = localParts(hourStart, tz);
      if (property.closedDays.includes(dayOfWeek)) throw new BadRequestError('The property is closed on that day');
      if (!property.is24Hours && (minute < property.openMinute || minute + 60 > property.closeMinute)) {
        throw new BadRequestError('The selected time is outside the property\'s opening hours');
      }
    }

    return {
      context: ctx,
      startsAt,
      endsAt,
      occupiedUntil: new Date(endsAt.getTime() + property.turnoverMinutes * 60_000),
      timezone: tz,
      checkIn: { date: zonedDateString(startsAt, tz), time: zonedTimeString(startsAt, tz) },
      checkOut: { date: zonedDateString(endsAt, tz), time: zonedTimeString(endsAt, tz) },
      totalDurationMinutes: hours * 60,
      pricing: this.buildSnapshot(ctx, startsAt, hours),
    };
  }

  /** Total = room + fees + taxes − discounts, all integer paise. */
  buildSnapshot(ctx: StayContext, startsAt: Date, hours: number): PriceSnapshot {
    const tz = ctx.property.timezone || DEFAULT_TIMEZONE;
    const items: PriceItem[] = [];
    const prices = Array.from({ length: hours }, (_, i) => this.hourlyPricePaise(ctx, new Date(startsAt.getTime() + i * HOUR_MS)));

    // One room line per run of consecutive hours at the same price
    let runStart = 0;
    for (let i = 1; i <= hours; i++) {
      if (i < hours && prices[i] === prices[runStart]) continue;
      const qty = i - runStart;
      const from = zonedTimeString(new Date(startsAt.getTime() + runStart * HOUR_MS), tz);
      const to = zonedTimeString(new Date(startsAt.getTime() + i * HOUR_MS), tz);
      items.push({
        type: 'room',
        description: `${ctx.name}, ${from}–${to} (${qty} × ${formatRupees(prices[runStart])})`,
        quantity: qty,
        unitAmountPaise: prices[runStart],
        amountPaise: prices[runStart] * qty,
      });
      runStart = i;
    }

    const subtotalPaise = items.reduce((sum, item) => sum + item.amountPaise, 0);
    const feesPaise = 0;
    const discountPaise = 0;
    const taxRateBps = env.TAX_RATE_BPS;
    const taxesPaise = applyBps(subtotalPaise + feesPaise - discountPaise, taxRateBps);
    if (taxesPaise > 0) {
      items.push({ type: 'tax', description: `GST (${taxRateBps / 100}%)`, quantity: 1, unitAmountPaise: taxesPaise, amountPaise: taxesPaise });
    }

    return {
      items, subtotalPaise, feesPaise, taxesPaise, discountPaise,
      totalPaise: subtotalPaise + feesPaise + taxesPaise - discountPaise,
      taxRateBps,
      currency: ctx.currency,
    };
  }

  /**
   * Refund owed when a confirmed booking is cancelled `now`, under the property's policy.
   *   flexible: 100% until 1h before;            0% after
   *   moderate: 100% until 6h before; 50% until 1h before; 0% after
   *   strict:    50% until 24h before;            0% after
   */
  cancellationRefund(policy: CancellationPolicy, totalPaise: number, startsAt: Date, now: Date = new Date()) {
    const hoursBefore = (startsAt.getTime() - now.getTime()) / HOUR_MS;
    const tiers: Record<CancellationPolicy, Array<[number, number]>> = {
      flexible: [[1, 100]],
      moderate: [[6, 100], [1, 50]],
      strict: [[24, 50]],
    };
    const tier = (tiers[policy] ?? tiers.moderate).find(([minHours]) => hoursBefore >= minHours);
    const percent = tier ? tier[1] : 0;
    return {
      refundPaise: Math.floor((totalPaise * percent) / 100),
      percent,
      rule: tier ? `${policy}: ${percent}% when cancelled ≥${tier[0]}h before check-in` : `${policy}: no refund this close to check-in`,
    };
  }
}

export const pricingService = new PricingService();

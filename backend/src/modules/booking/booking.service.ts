import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { prisma, Prisma, Tx } from '../../lib/prisma';
import type { BookingStatus, Payment } from '../../generated/prisma/client';
import { pricingService, CancellationPolicy, Quote } from '../pricing/pricing.service';
import {
  ACTIVE_STATUSES, HOLD_STATUSES, expireLapsedHolds, freeUnitIds, lockUnits,
} from '../inventory/availability.service';
import { refundService } from '../payment/refund.service';
import { audit } from '../audit/audit.service';
import { bookingInclude, toBookingDTO, toPaymentDTO, toRefundDTO, BookingDTO } from './booking.mapper';
import { broadcastInventoryUpdate, sendUserNotification } from '../../config/socket';
import { bookingExpirationQueue, notificationQueue } from '../../config/bull';
import {
  runInTransaction, isExclusionViolation, isUniqueViolation,
} from '../../core/utils/transaction';
import { BadRequestError, ConflictError, NotFoundError } from '../../core/errors';
import { isUuid } from '../../core/utils/validators';
import { logger } from '../../core/utils/logger';
import env from '../../config/environment';

export interface Actor {
  userId: string;
  role: 'user' | 'provider' | 'admin' | 'support';
}

export type SettleOutcome = 'confirmed' | 'already_confirmed' | 'refund_required';
export type HostAction = 'check_in' | 'check_out' | 'no_show';

export interface HoldInput {
  roomTypeId: string;
  startsAt: Date;
  endsAt: Date;
  guests: { adults: number; children: number };
}

const CHECK_IN_EARLY_MINUTES = 60;

const HOST_TRANSITIONS: Record<HostAction, { from: BookingStatus; to: BookingStatus; stamp: 'checkedInAt' | 'checkedOutAt' | 'noShowAt' }> = {
  check_in: { from: 'confirmed', to: 'checked_in', stamp: 'checkedInAt' },
  check_out: { from: 'checked_in', to: 'completed', stamp: 'checkedOutAt' },
  no_show: { from: 'confirmed', to: 'no_show', stamp: 'noShowAt' },
};

const newBookingCode = () => `RST-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

/** Locks a booking row for the rest of the transaction. */
const lockBooking = (tx: Tx, bookingId: string) =>
  tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;

const priceItemsCreate = (quote: Quote) => ({
  create: quote.pricing.items.map((item, position) => ({ position, ...item })),
});

export class BookingService {
  /**
   * Server-side quote for a stay, including whether a physical unit is free for all of it.
   * Reserves nothing (plan §6.1 step 3).
   */
  async quote(input: HoldInput) {
    const ctx = await pricingService.loadContext(input.roomTypeId);
    const quote = pricingService.price(ctx, input);
    const units = await prisma.roomUnit.findMany({ where: { roomTypeId: ctx.id, status: 'active' }, select: { id: true } });
    const free = await freeUnitIds(prisma, units.map((u) => u.id), quote.startsAt, quote.occupiedUntil, new Date());
    if (free.length === 0) throw new ConflictError('No room of this type is free for the whole stay');
    return {
      property: { id: ctx.property.id, name: ctx.property.name, slug: ctx.property.slug, timezone: quote.timezone, cancellationPolicy: ctx.property.cancellationPolicy },
      room: { id: ctx.id, name: ctx.name, type: ctx.category },
      startsAt: quote.startsAt,
      endsAt: quote.endsAt,
      timezone: quote.timezone,
      checkIn: quote.checkIn,
      checkOut: quote.checkOut,
      totalDurationMinutes: quote.totalDurationMinutes,
      availableUnits: free.length,
      pricing: quote.pricing,
    };
  }

  /**
   * Creates a time-limited hold on one physical unit (plan §6.1 step 4, §6.3).
   *
   * In one transaction: lock the room type's unit rows (SELECT … FOR UPDATE), replay an
   * existing hold for the same idempotency key, expire lapsed holds on those units, pick a
   * unit with no overlapping booking or block, insert the booking. The GiST exclusion
   * constraint is the final guard; a violation becomes a 409.
   */
  async createHold(
    userId: string,
    input: HoldInput,
    clientKey?: string
  ): Promise<{ booking: BookingDTO; holdExpiresAt: Date; replayed: boolean }> {
    const idempotencyKey = clientKey ? `hold:${userId}:${clientKey}` : `hold:${uuidv4()}`;
    if (clientKey) {
      const existing = await prisma.booking.findUnique({ where: { idempotencyKey }, include: bookingInclude });
      if (existing) return { booking: toBookingDTO(existing), holdExpiresAt: existing.holdExpiresAt!, replayed: true };
    }

    const ctx = await pricingService.loadContext(input.roomTypeId);
    const quote = pricingService.price(ctx, input); // validation + price, before taking any locks
    const holdExpiresAt = new Date(Date.now() + env.HOLD_DURATION_MINUTES * 60_000);

    let result: { bookingId: string; replayed: boolean; expired: string[] };
    try {
      result = await runInTransaction(async (tx) => {
        const units = await lockUnits(tx, { roomTypeId: ctx.id });
        if (units.length === 0) throw new ConflictError('This room has no bookable units');

        if (clientKey) {
          const replay = await tx.booking.findUnique({ where: { idempotencyKey }, select: { id: true } });
          if (replay) return { bookingId: replay.id, replayed: true, expired: [] };
        }

        const now = new Date();
        const expired = await expireLapsedHolds(tx, units, now);
        const free = await freeUnitIds(tx, units, quote.startsAt, quote.occupiedUntil, now);
        if (free.length === 0) throw new ConflictError('No room of this type is free for that time');

        const booking = await tx.booking.create({
          data: {
            bookingCode: newBookingCode(),
            userId,
            propertyId: ctx.propertyId,
            roomTypeId: ctx.id,
            roomUnitId: free[0],
            status: 'held',
            startsAt: quote.startsAt,
            endsAt: quote.endsAt,
            occupiedUntil: quote.occupiedUntil,
            timezone: quote.timezone,
            totalDurationMinutes: quote.totalDurationMinutes,
            guestsAdults: input.guests.adults,
            guestsChildren: input.guests.children,
            holdExpiresAt,
            subtotalPaise: quote.pricing.subtotalPaise,
            feesPaise: quote.pricing.feesPaise,
            taxesPaise: quote.pricing.taxesPaise,
            discountPaise: quote.pricing.discountPaise,
            totalPaise: quote.pricing.totalPaise,
            taxRateBps: quote.pricing.taxRateBps,
            currency: quote.pricing.currency,
            idempotencyKey,
            priceItems: priceItemsCreate(quote),
          },
          select: { id: true },
        });
        return { bookingId: booking.id, replayed: false, expired };
      });
    } catch (error) {
      if (isExclusionViolation(error)) throw new ConflictError('That time was just taken. Please pick another slot.');
      if (clientKey && isUniqueViolation(error)) {
        const existing = await prisma.booking.findUnique({ where: { idempotencyKey }, include: bookingInclude });
        if (existing) return { booking: toBookingDTO(existing), holdExpiresAt: existing.holdExpiresAt!, replayed: true };
      }
      throw error;
    }

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: result.bookingId }, include: bookingInclude });
    if (!result.replayed) {
      await this.afterExpired(result.expired);
      if (bookingExpirationQueue) {
        await bookingExpirationQueue.add(
          'expire-hold',
          { bookingId: booking.id },
          { delay: env.HOLD_DURATION_MINUTES * 60_000, jobId: `hold-${booking.id}` }
        );
      }
      await broadcastInventoryUpdate(booking.propertyId, booking.roomTypeId, 'held', {
        startsAt: booking.startsAt.toISOString(), endsAt: booking.endsAt.toISOString(),
      });
      logger.info({ bookingId: booking.id, userId }, 'Hold created');
    }
    return { booking: toBookingDTO(booking), holdExpiresAt: booking.holdExpiresAt ?? holdExpiresAt, replayed: result.replayed };
  }

  /** Confirms a held booking for payment at a participating property. */
  async confirmPayAtHotel(bookingId: string, userId: string): Promise<BookingDTO> {
    if (!isUuid(bookingId)) throw new NotFoundError('Booking');
    const result = await runInTransaction(async (tx) => {
      await lockBooking(tx, bookingId);
      const booking = await tx.booking.findFirst({ where: { id: bookingId, userId }, include: bookingInclude });
      if (!booking) throw new NotFoundError('Booking');
      const metadata = booking.metadata && typeof booking.metadata === 'object' && !Array.isArray(booking.metadata)
        ? booking.metadata as Prisma.JsonObject
        : {};
      if (booking.status === 'confirmed' && metadata.paymentMethod === 'pay_at_hotel') {
        return { booking, newlyConfirmed: false };
      }
      if (!booking.property.payAtHotel) throw new BadRequestError('Pay at Hotel is not available for this property');
      if (booking.status !== 'held' || !booking.holdExpiresAt || booking.holdExpiresAt <= new Date()) {
        throw new BadRequestError('This reservation hold has expired. Please choose your room and time again.');
      }
      const confirmed = await tx.booking.update({
        where: { id: booking.id },
        data: {
          status: 'confirmed',
          confirmedAt: new Date(),
          holdExpiresAt: null,
          metadata: { ...metadata, paymentMethod: 'pay_at_hotel' },
        },
        include: bookingInclude,
      });
      return { booking: confirmed, newlyConfirmed: true };
    });
    if (result.newlyConfirmed) await this.afterConfirmed(result.booking);
    return toBookingDTO(result.booking);
  }

  /**
   * Applies a captured payment to its booking (plan §6.1 step 8, §6.4).
   *  - held / pending_payment → confirmed (the row never left the active set, so no one else
   *    can hold an overlapping interval on this unit)
   *  - expired → late payment: re-allocate a free unit of the same type, else refund
   *  - already confirmed by this payment → no-op (duplicate webhook)
   *  - cancelled, confirmed by another payment, stay already started → refund
   */
  async settlePaidBooking(payment: Payment): Promise<{ outcome: SettleOutcome; booking: BookingDTO }> {
    const outcome = await runInTransaction(async (tx): Promise<SettleOutcome | 'late'> => {
      await lockBooking(tx, payment.bookingId);
      const booking = await tx.booking.findUniqueOrThrow({ where: { id: payment.bookingId } });

      if (['confirmed', 'checked_in', 'completed', 'no_show'].includes(booking.status)) {
        return booking.confirmedPaymentId === payment.id ? 'already_confirmed' : 'refund_required';
      }
      if (booking.status === 'cancelled') return 'refund_required';
      if (booking.status === 'expired') return 'late';

      await tx.booking.update({
        where: { id: booking.id },
        data: { status: 'confirmed', confirmedPaymentId: payment.id, confirmedAt: new Date(), holdExpiresAt: null },
      });
      return 'confirmed';
    });

    let final: SettleOutcome = outcome === 'late' ? await this.reclaimAndConfirm(payment) : outcome;
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: payment.bookingId }, include: bookingInclude });
    if (final === 'confirmed') {
      await this.afterConfirmed(booking);
    } else if (outcome === 'late') {
      logger.warn({ bookingId: booking.id, paymentId: payment.id }, 'Late payment: no unit free for the stay any more');
      final = 'refund_required';
    }
    return { outcome: final, booking: toBookingDTO(booking) };
  }

  /** Late payment after the hold expired: confirm only if some unit of the type is still free. */
  private async reclaimAndConfirm(payment: Payment): Promise<SettleOutcome> {
    try {
      return await runInTransaction(async (tx) => {
        const booking = await tx.booking.findUniqueOrThrow({ where: { id: payment.bookingId } });
        const now = new Date();
        if (booking.startsAt <= now) return 'refund_required';

        const units = await lockUnits(tx, { roomTypeId: booking.roomTypeId });
        await lockBooking(tx, booking.id);
        const current = await tx.booking.findUniqueOrThrow({ where: { id: booking.id } });
        if (current.status !== 'expired') return current.confirmedPaymentId === payment.id ? 'already_confirmed' : 'refund_required';

        await expireLapsedHolds(tx, units, now);
        // Prefer the unit originally held, then any other free unit of the same type
        const free = await freeUnitIds(tx, units, current.startsAt, current.occupiedUntil, now, current.id);
        const unitId = free.includes(current.roomUnitId) ? current.roomUnitId : free[0];
        if (!unitId) return 'refund_required';

        await tx.booking.update({
          where: { id: current.id },
          data: {
            status: 'confirmed', roomUnitId: unitId, confirmedPaymentId: payment.id,
            confirmedAt: now, confirmedAfterExpiry: true, holdExpiresAt: null,
          },
        });
        return 'confirmed';
      });
    } catch (error) {
      if (isExclusionViolation(error)) return 'refund_required';
      throw error;
    }
  }

  private async afterConfirmed(booking: Prisma.BookingGetPayload<{ include: typeof bookingInclude }>): Promise<void> {
    if (bookingExpirationQueue) {
      try {
        const job = await bookingExpirationQueue.getJob(`hold-${booking.id}`);
        if (job) await job.remove();
      } catch { /* already processed or locked by a worker; it re-checks state anyway */ }
    }
    await broadcastInventoryUpdate(booking.propertyId, booking.roomTypeId, 'booked', {
      startsAt: booking.startsAt.toISOString(), endsAt: booking.endsAt.toISOString(),
    });
    if (notificationQueue) {
      await notificationQueue.add('booking-confirmed', { userId: booking.userId, bookingId: booking.id, bookingCode: booking.bookingCode });
    }
    await sendUserNotification(booking.userId, {
      type: 'booking_confirmed',
      title: 'Booking confirmed',
      message: `Your booking ${booking.bookingCode} is confirmed.`,
      data: { bookingId: booking.id },
    });
    logger.info({ bookingId: booking.id }, 'Booking confirmed');
  }

  /** Expires one booking if its hold lapsed. Idempotent; false when there was nothing to do. */
  async expireBooking(bookingId: string): Promise<boolean> {
    if (!isUuid(bookingId)) return false;
    const expired = await prisma.booking.updateManyAndReturn({
      where: { id: bookingId, status: { in: HOLD_STATUSES }, holdExpiresAt: { lte: new Date() } },
      data: { status: 'expired', expiredAt: new Date() },
      select: { id: true },
    });
    await this.afterExpired(expired.map((b) => b.id));
    return expired.length > 0;
  }

  /** Expires every lapsed hold (worker/maintenance tick). One statement; safe to repeat. */
  async expireStaleHolds(): Promise<number> {
    const expired = await prisma.booking.updateManyAndReturn({
      where: { status: { in: HOLD_STATUSES }, holdExpiresAt: { lte: new Date() } },
      data: { status: 'expired', expiredAt: new Date() },
      select: { id: true },
    });
    await this.afterExpired(expired.map((b) => b.id));
    if (expired.length > 0) logger.info({ expired: expired.length }, 'Expired stale booking holds');
    return expired.length;
  }

  private async afterExpired(bookingIds: string[]): Promise<void> {
    if (bookingIds.length === 0) return;
    const bookings = await prisma.booking.findMany({
      where: { id: { in: bookingIds } },
      select: { id: true, userId: true, propertyId: true, roomTypeId: true, bookingCode: true, startsAt: true, endsAt: true },
    });
    for (const b of bookings) {
      await broadcastInventoryUpdate(b.propertyId, b.roomTypeId, 'available', { startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString() });
      await sendUserNotification(b.userId, {
        type: 'hold_expired',
        title: 'Reservation hold expired',
        message: `Your hold for booking ${b.bookingCode} expired before payment completed.`,
        data: { bookingId: b.id },
      });
    }
  }

  /**
   * Cancels a booking. Customers cancel their own; admins any. Holds are released with no
   * refund. Confirmed stays are refunded per the property's policy; the provider refund is
   * requested after the transaction commits, never inside it.
   */
  async cancelBooking(bookingId: string, actor: Actor, reason: string) {
    if (!isUuid(bookingId)) throw new NotFoundError('Booking');
    const existing = await prisma.booking.findFirst({
      where: { id: bookingId, ...(actor.role !== 'admin' && { userId: actor.userId }) },
      include: { property: { select: { cancellationPolicy: true } } },
    });
    if (!existing) throw new NotFoundError('Booking');

    const now = new Date();
    let refundPaise = 0;
    let refundRule: string;
    if (HOLD_STATUSES.includes(existing.status)) {
      refundRule = 'Hold cancelled before payment';
    } else if (existing.status === 'confirmed') {
      if (existing.startsAt <= now) throw new BadRequestError('This stay has already started and can no longer be cancelled online');
      const outcome = pricingService.cancellationRefund(
        existing.property.cancellationPolicy as CancellationPolicy, existing.totalPaise, existing.startsAt, now
      );
      refundPaise = outcome.refundPaise;
      refundRule = outcome.rule;
    } else {
      throw new BadRequestError(`A ${existing.status.replace('_', ' ')} booking cannot be cancelled`);
    }

    // Conditional on the status we evaluated, so a concurrent payment/expiry can't be overwritten
    const updated = await prisma.booking.updateMany({
      where: { id: existing.id, status: existing.status },
      data: {
        status: 'cancelled', holdExpiresAt: null, cancelReason: reason, cancelledAt: now,
        cancelledById: actor.userId, cancellationRule: refundRule, refundPaise,
      },
    });
    if (updated.count === 0) throw new ConflictError('This booking changed while cancelling; please refresh and try again');

    let refund = null;
    if (refundPaise > 0 && existing.confirmedPaymentId) {
      const payment = await prisma.payment.findFirst({
        where: { id: existing.confirmedPaymentId, status: { in: ['captured', 'partially_refunded'] } },
      });
      if (payment) {
        refund = await refundService.initiate({
          payment, amountPaise: refundPaise, reason: 'customer_cancellation',
          idempotencyKey: `cancel:${existing.id}`, note: refundRule, actor,
        });
      }
    }

    await broadcastInventoryUpdate(existing.propertyId, existing.roomTypeId, 'available', {
      startsAt: existing.startsAt.toISOString(), endsAt: existing.endsAt.toISOString(),
    });
    await audit(actor, 'booking.cancel', 'booking', existing.id, { reason, refundPaise, refundRule });
    logger.info({ bookingId: existing.id, refundPaise }, 'Booking cancelled');

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: existing.id }, include: bookingInclude });
    return { booking: toBookingDTO(booking), refund: refund && toRefundDTO(refund), refundRule };
  }

  /** Host (property owner) or admin moves a booking through check-in, check-out or no-show. */
  async hostTransition(bookingId: string, actor: Actor, action: HostAction): Promise<BookingDTO> {
    if (!isUuid(bookingId)) throw new NotFoundError('Booking');
    const booking = await prisma.booking.findFirst({
      where: { id: bookingId, ...(actor.role !== 'admin' && { property: { hostId: actor.userId } }) },
    });
    if (!booking) throw new NotFoundError('Booking'); // don't reveal other hosts' bookings

    const rule = HOST_TRANSITIONS[action];
    if (booking.status !== rule.from) {
      throw new BadRequestError(`Only a ${rule.from.replace('_', ' ')} booking can be marked ${rule.to.replace('_', ' ')}`);
    }
    const now = new Date();
    if (action === 'check_in') {
      if (now.getTime() < booking.startsAt.getTime() - CHECK_IN_EARLY_MINUTES * 60_000) {
        throw new BadRequestError(`Check-in opens ${CHECK_IN_EARLY_MINUTES} minutes before the stay starts`);
      }
      if (now >= booking.endsAt) throw new BadRequestError('This stay has already ended');
    }
    if (action === 'no_show' && now < booking.startsAt) {
      throw new BadRequestError('A booking can only be marked no-show after its start time');
    }

    const updated = await prisma.booking.updateMany({
      where: { id: booking.id, status: rule.from },
      data: { status: rule.to, [rule.stamp]: now },
    });
    if (updated.count === 0) throw new ConflictError('This booking changed; please refresh and try again');

    await audit(actor, `booking.${action}`, 'booking', booking.id, { from: rule.from, to: rule.to });
    await sendUserNotification(booking.userId, {
      type: `booking_${action}`,
      title: action === 'check_in' ? 'Checked in' : action === 'check_out' ? 'Checked out' : 'Marked as no-show',
      message: `Booking ${booking.bookingCode} is now ${rule.to.replace('_', ' ')}.`,
      data: { bookingId: booking.id },
    });
    const fresh = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id }, include: bookingInclude });
    return toBookingDTO(fresh, { includeGuest: true });
  }

  async getUserBookings(userId: string, page = 1, limit = 10, status?: BookingStatus) {
    const where: Prisma.BookingWhereInput = { userId, ...(status && { status }) };
    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({ where, include: bookingInclude, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      prisma.booking.count({ where }),
    ]);
    return { bookings: bookings.map((b) => toBookingDTO(b)), pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
  }

  /** Details for the customer, the owning host, admins and support; 404 for anyone else. */
  async getBookingForActor(bookingId: string, actor: Actor) {
    if (!isUuid(bookingId)) throw new NotFoundError('Booking');
    const booking = await prisma.booking.findUnique({ where: { id: bookingId }, include: bookingInclude });
    if (!booking) throw new NotFoundError('Booking');

    const isOwner = booking.userId === actor.userId;
    const isHost = actor.role === 'provider' && booking.property.hostId === actor.userId;
    const isStaff = actor.role === 'admin' || actor.role === 'support';
    if (!isOwner && !isHost && !isStaff) throw new NotFoundError('Booking');

    const [payments, refunds] = await Promise.all([
      prisma.payment.findMany({ where: { bookingId }, orderBy: { createdAt: 'desc' } }),
      prisma.refund.findMany({ where: { bookingId }, orderBy: { createdAt: 'desc' } }),
    ]);
    return {
      booking: toBookingDTO(booking, { includeGuest: isHost || isStaff }),
      payments: payments.map(toPaymentDTO),
      refunds: refunds.map(toRefundDTO),
    };
  }

  async listHostBookings(providerId: string, opts: { status?: BookingStatus; page?: number; limit?: number; from?: Date; to?: Date }) {
    const page = opts.page ?? 1;
    const limit = Math.min(opts.limit ?? 20, 100);
    const where: Prisma.BookingWhereInput = {
      property: { hostId: providerId },
      status: opts.status ?? { in: ['confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'] },
      ...((opts.from || opts.to) && { startsAt: { ...(opts.from && { gte: opts.from }), ...(opts.to && { lt: opts.to }) } }),
    };
    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({ where, include: bookingInclude, orderBy: { startsAt: 'asc' }, skip: (page - 1) * limit, take: limit }),
      prisma.booking.count({ where }),
    ]);
    return {
      bookings: bookings.map((b) => toBookingDTO(b, { includeGuest: true })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  }
}

export { ACTIVE_STATUSES };
export const bookingService = new BookingService();

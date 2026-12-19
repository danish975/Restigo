import { Prisma } from '../../lib/prisma';
import type { Payment, Refund } from '../../generated/prisma/client';
import { zonedDateString, zonedTimeString } from '../../core/utils/time';

export const bookingInclude = {
  priceItems: { orderBy: { position: 'asc' } },
  property: { select: { id: true, name: true, slug: true, timezone: true, cancellationPolicy: true, payAtHotel: true, hostId: true, images: { orderBy: { position: 'asc' }, take: 1, select: { url: true } } } },
  roomType: { select: { id: true, name: true, category: true } },
  roomUnit: { select: { id: true, roomNumber: true } },
  user: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
} satisfies Prisma.BookingInclude;

export type BookingWithRelations = Prisma.BookingGetPayload<{ include: typeof bookingInclude }>;

/** API shape of a booking (paise amounts; times as UTC instants plus property-local labels). */
export const toBookingDTO = (b: BookingWithRelations, opts: { includeGuest?: boolean } = {}) => ({
  id: b.id,
  bookingCode: b.bookingCode,
  status: b.status,
  startsAt: b.startsAt,
  endsAt: b.endsAt,
  timezone: b.timezone,
  checkIn: { date: zonedDateString(b.startsAt, b.timezone), time: zonedTimeString(b.startsAt, b.timezone) },
  checkOut: { date: zonedDateString(b.endsAt, b.timezone), time: zonedTimeString(b.endsAt, b.timezone) },
  totalDurationMinutes: b.totalDurationMinutes,
  guests: { adults: b.guestsAdults, children: b.guestsChildren },
  holdExpiresAt: b.holdExpiresAt,
  pricing: {
    items: b.priceItems.map(({ type, description, quantity, unitAmountPaise, amountPaise }) => ({ type, description, quantity, unitAmountPaise, amountPaise })),
    subtotalPaise: b.subtotalPaise,
    feesPaise: b.feesPaise,
    taxesPaise: b.taxesPaise,
    discountPaise: b.discountPaise,
    totalPaise: b.totalPaise,
    taxRateBps: b.taxRateBps,
    currency: b.currency,
  },
  cancellation: b.cancelledAt
    ? { reason: b.cancelReason, cancelledAt: b.cancelledAt, policy: b.cancellationRule, refundPaise: b.refundPaise }
    : undefined,
  confirmedAt: b.confirmedAt,
  checkedInAt: b.checkedInAt,
  checkedOutAt: b.checkedOutAt,
  paymentId: b.confirmedPaymentId,
  paymentMethod: b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata) && b.metadata.paymentMethod === 'pay_at_hotel'
    ? 'pay_at_hotel' as const
    : undefined,
  property: {
    id: b.property.id, name: b.property.name, slug: b.property.slug, timezone: b.property.timezone,
    images: b.property.images.map((i) => i.url), payAtHotel: b.property.payAtHotel,
  },
  room: { id: b.roomType.id, name: b.roomType.name, type: b.roomType.category, roomNumber: b.roomUnit.roomNumber },
  ...(opts.includeGuest && { user: b.user }),
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
});

export type BookingDTO = ReturnType<typeof toBookingDTO>;

export const toPaymentDTO = (p: Payment) => ({
  id: p.id,
  bookingId: p.bookingId,
  provider: p.provider,
  providerOrderId: p.providerOrderId,
  providerPaymentId: p.providerPaymentId,
  amountPaise: p.amountPaise,
  refundedPaise: p.refundedPaise,
  currency: p.currency,
  status: p.status,
  method: p.method,
  capturedAt: p.capturedAt,
  failureReason: p.failureReason,
  mismatch: p.mismatchReason ? { reason: p.mismatchReason, detectedAt: p.mismatchDetectedAt, providerAmountPaise: p.providerAmountPaise } : undefined,
  createdAt: p.createdAt,
});

export const toRefundDTO = (r: Refund) => ({
  id: r.id,
  paymentId: r.paymentId,
  bookingId: r.bookingId,
  amountPaise: r.amountPaise,
  currency: r.currency,
  reason: r.reason,
  note: r.note,
  status: r.status,
  attempts: r.attempts,
  lastError: r.lastError,
  processedAt: r.processedAt,
  createdAt: r.createdAt,
});

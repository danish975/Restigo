import { BaseEntity } from './api';

export type SlotStatus = 'available' | 'held' | 'booked' | 'blocked' | 'expired';

/** Mirrors the backend state machine (plan §6.2). */
export type BookingStatus =
  | 'held' | 'pending_payment' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled' | 'expired' | 'no_show';

/** One hour of a room type's availability (computed by the API, not stored). */
export interface InventorySlot {
  id: string;          // the slot's UTC start instant
  startTime: string;   // property-local wall clock
  endTime: string;
  startsAt: string;    // UTC ISO instant
  endsAt: string;
  durationMinutes: number;
  status: 'available' | 'booked';
  bookable: boolean;
  availableUnits: number;
  basePrice: number;   // rupees, for display
  pricePaise: number;
  currency: string;
}

export interface PriceItem {
  type: 'room' | 'fee' | 'tax' | 'discount';
  description: string;
  quantity: number;
  unitAmountPaise: number;
  amountPaise: number;
}

/** Server-generated price snapshot. All amounts are integer paise. */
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

export interface Quote {
  property: { id: string; name: string; slug: string; timezone: string; cancellationPolicy: string };
  room: { id: string; name: string; type: string };
  availableUnits: number;
  startsAt: string;
  endsAt: string;
  timezone: string;
  checkIn: { date: string; time: string };
  checkOut: { date: string; time: string };
  totalDurationMinutes: number;
  pricing: PriceSnapshot;
}

/** Populated references; fields are absent when the API returns a bare id. */
export interface PropertyRef { id?: string; name?: string; slug?: string; images?: string[]; timezone?: string }
export interface RoomRef { id?: string; name?: string; type?: string; roomNumber?: string }
export interface UserRef { id?: string; firstName?: string; lastName?: string; email?: string; phone?: string }

export interface Booking extends BaseEntity {
  bookingCode: string;
  user?: UserRef;        // included for hosts and staff
  property: PropertyRef;
  room: RoomRef;
  status: BookingStatus;
  startsAt: string;
  endsAt: string;
  timezone: string;
  checkIn: { date: string; time: string };
  checkOut: { date: string; time: string };
  totalDurationMinutes: number;
  pricing: PriceSnapshot;
  guests: { adults: number; children: number };
  holdExpiresAt?: string;
  paymentId?: string;
  paymentMethod?: 'pay_at_hotel';
  cancellation?: { reason: string; cancelledAt: string; policy: string; refundPaise: number };
}

export type PaymentStatus = 'created' | 'failed' | 'authorized' | 'captured' | 'partially_refunded' | 'refunded';

export interface Payment extends BaseEntity {
  bookingId: string;
  provider: 'razorpay' | 'simulated';
  providerOrderId: string;
  providerPaymentId?: string;
  amountPaise: number;
  refundedPaise: number;
  currency: string;
  status: PaymentStatus;
  method?: string;
  failureReason?: string;
}

export interface Refund extends BaseEntity {
  amountPaise: number;
  status: 'requested' | 'pending' | 'processed' | 'failed';
  reason: string;
  note?: string;
  processedAt?: string;
}

export interface PaymentOrder {
  paymentId: string;
  provider: 'razorpay' | 'simulated';
  orderId: string;
  amountPaise: number;
  currency: string;
  keyId: string | null;
  bookingId: string;
  bookingCode: string;
  holdExpiresAt?: string;
}

export interface CaptureResult {
  outcome: 'confirmed' | 'already_confirmed' | 'refund_required' | 'mismatch' | 'unknown_order' | 'failed' | 'authorized' | 'ignored';
  bookingStatus?: BookingStatus;
}

export const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = {
  held: 'Held',
  pending_payment: 'Awaiting payment',
  confirmed: 'Confirmed',
  checked_in: 'Checked in',
  completed: 'Completed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  no_show: 'No-show',
};

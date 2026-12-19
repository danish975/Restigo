import crypto from 'crypto';
import http from 'http';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../src/app';
import { prisma } from '../src/lib/prisma';
import { setPaymentGateway, PaymentGateway, GatewayPayment, GatewayRefund } from '../src/config/razorpay';
import type { PropertyType, CancellationPolicy } from '../src/generated/prisma/client';

export const API = '/api/v1';
const HOUR = 3_600_000;
let server: http.Server;

/** Tables emptied between test files (amenities are migration-seeded reference data). */
const DATA_TABLES = [
  'audit_logs', 'notifications', 'reviews', 'webhook_events', 'refunds', 'booking_price_items', 'bookings', 'payments',
  'availability_blocks', 'pricing_rules', 'room_units', 'room_types', 'property_amenities', 'property_images',
  'properties', 'auth_tokens', 'refresh_tokens', 'users',
];

export const resetDatabase = async () => {
  const db = new URL(process.env.DATABASE_URL!).pathname;
  if (!/test/i.test(db)) throw new Error(`Refusing to truncate non-test database ${db}`);
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${DATA_TABLES.map((t) => `"${t}"`).join(', ')} CASCADE`);
};

export const startTestApp = async (): Promise<void> => {
  await resetDatabase();
  server = app.listen(0);
};

export const stopTestApp = async (): Promise<void> => {
  setPaymentGateway(undefined);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  await prisma.$disconnect();
};

export const api = () => request(server);

let seq = 0;
const unique = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

export interface TestUser { id: string; token: string; email: string }

export const registerUser = async (role: 'user' | 'provider' = 'user'): Promise<TestUser> => {
  const email = `u${unique()}@test.local`;
  const res = await api().post(`${API}/auth/register`).send({ email, password: 'Passw0rdX', firstName: 'Test', lastName: 'User', role });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.data.user.id, token: res.body.data.accessToken, email };
};

/** Admin/support accounts can't self-register; create the row and mint a token for it. */
export const staffUser = async (role: 'admin' | 'support' = 'admin'): Promise<TestUser> => {
  const email = `${role}${unique()}@test.local`;
  const user = await prisma.user.create({ data: { email, firstName: 'Staff', lastName: role, role } });
  return { id: user.id, email, token: jwt.sign({ userId: user.id, email, role }, process.env.JWT_ACCESS_SECRET!) };
};

export const auth = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });

export interface Listing { propertyId: string; roomTypeId: string; unitIds: string[]; timezone: string }

/** An active property with one room type and `units` physical rooms (direct DB insert). */
export const createListing = async (
  hostId: string,
  opts: {
    units?: number; price?: number; policy?: CancellationPolicy; minHours?: number; maxHours?: number;
    timezone?: string; is24Hours?: boolean; openHour?: number; closeHour?: number; turnoverMinutes?: number; type?: PropertyType;
  } = {}
): Promise<Listing> => {
  const property = await prisma.property.create({
    data: {
      hostId,
      name: `Test Hotel ${unique()}`,
      slug: `test-hotel-${unique()}`,
      description: 'A clean, quiet test property for automated tests.',
      type: opts.type ?? 'hotel',
      addressLine: '1 Test Road', city: 'Delhi', state: 'DL', country: 'India',
      latitude: 28.6, longitude: 77.2,
      timezone: opts.timezone ?? 'Asia/Kolkata',
      cancellationPolicy: opts.policy ?? 'moderate',
      minBookingHours: opts.minHours ?? 1,
      maxBookingHours: opts.maxHours ?? 24,
      turnoverMinutes: opts.turnoverMinutes ?? 0,
      contactPhone: '+910000000000', contactEmail: 'host@test.local',
      priceMinPaise: 10000, priceMaxPaise: 50000,
      is24Hours: opts.is24Hours ?? true,
      openMinute: (opts.openHour ?? 0) * 60,
      closeMinute: (opts.closeHour ?? 24) * 60,
      status: 'active',
    },
  });
  const roomType = await prisma.roomType.create({
    data: {
      propertyId: property.id, name: 'Deluxe Room', category: 'deluxe', capacityAdults: 2, capacityChildren: 1,
      basePricePaise: Math.round((opts.price ?? 999.5) * 100),
      units: { create: Array.from({ length: opts.units ?? 1 }, (_, i) => ({ roomNumber: `R${i + 1}` })) },
    },
    include: { units: true },
  });
  return { propertyId: property.id, roomTypeId: roomType.id, unitIds: roomType.units.map((u) => u.id), timezone: property.timezone };
};

/** A whole-hour interval starting `startInHours` from the next full hour (UTC hour = IST half hour, so use IST-aligned). */
export const stay = (startInHours = 3, hours = 2, tzOffsetMinutes = 330) => {
  const offset = tzOffsetMinutes * 60_000;
  const localNow = Date.now() + offset;
  const nextLocalHour = Math.ceil(localNow / HOUR) * HOUR;
  const startsAt = new Date(nextLocalHour - offset + startInHours * HOUR);
  return { startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + hours * HOUR).toISOString() };
};

export const holdBody = (listing: Listing, interval: { startsAt: string; endsAt: string }) => ({
  roomId: listing.roomTypeId, ...interval, guests: { adults: 1, children: 0 },
});

const hmac = (secret: string, payload: string) => crypto.createHmac('sha256', secret).update(payload).digest('hex');
export const checkoutSignature = (orderId: string, paymentId: string) => hmac(process.env.RAZORPAY_KEY_SECRET!, `${orderId}|${paymentId}`);
export const webhookSignature = (body: string) => hmac(process.env.RAZORPAY_WEBHOOK_SECRET!, body);

/** In-memory Razorpay stand-in. `pay()` plays the customer completing Checkout. */
export class FakeGateway implements PaymentGateway {
  readonly keyId = 'rzp_test_fake';
  orders = new Map<string, { amountPaise: number; currency: string }>();
  payments = new Map<string, GatewayPayment>();
  refunds = new Map<string, GatewayRefund>();
  nextRefundFailure: 'throw' | 'throw-after-create' | null = null;
  refundStatus: 'pending' | 'processed' = 'processed';

  install(): this {
    setPaymentGateway(this);
    return this;
  }

  async createOrder(input: { amountPaise: number; currency: string }) {
    const id = `order_${unique()}`;
    this.orders.set(id, { amountPaise: input.amountPaise, currency: input.currency });
    return { id, amountPaise: input.amountPaise, currency: input.currency };
  }

  pay(orderId: string, opts: { status?: GatewayPayment['status']; amountPaise?: number } = {}): GatewayPayment {
    const order = this.orders.get(orderId);
    if (!order) throw new Error(`unknown order ${orderId}`);
    const payment: GatewayPayment = {
      id: `pay_${unique()}`, orderId, amountPaise: opts.amountPaise ?? order.amountPaise, currency: order.currency,
      status: opts.status ?? 'captured', method: 'upi',
      errorDescription: opts.status === 'failed' ? 'Card declined' : undefined,
    };
    this.payments.set(payment.id, payment);
    return { ...payment };
  }

  async fetchPayment(paymentId: string) {
    const p = this.payments.get(paymentId);
    if (!p) throw new Error('payment not found');
    return { ...p };
  }

  async capturePayment(paymentId: string) {
    const p = this.payments.get(paymentId)!;
    p.status = 'captured';
    return { ...p };
  }

  async fetchOrderPayments(orderId: string) {
    return [...this.payments.values()].filter((p) => p.orderId === orderId).map((p) => ({ ...p }));
  }

  async refund(paymentId: string, amountPaise: number, notes: Record<string, string>) {
    const failure = this.nextRefundFailure;
    this.nextRefundFailure = null;
    if (failure === 'throw') throw new Error('gateway unavailable');
    const refund: GatewayRefund = { id: `rfnd_${unique()}`, paymentId, amountPaise, status: this.refundStatus, notes };
    this.refunds.set(refund.id, refund);
    if (failure === 'throw-after-create') throw new Error('gateway timeout');
    return { ...refund };
  }

  async fetchRefund(_paymentId: string, refundId: string) {
    return { ...this.refunds.get(refundId)! };
  }

  async listRefunds(paymentId: string) {
    return [...this.refunds.values()].filter((r) => r.paymentId === paymentId).map((r) => ({ ...r }));
  }
}

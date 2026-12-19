import { prisma } from '../../src/lib/prisma';
import { paymentService } from '../../src/modules/payment/payment.service';
import { refundService } from '../../src/modules/payment/refund.service';
import { setPaymentGateway } from '../../src/config/razorpay';
import {
  API, api, auth, startTestApp, stopTestApp, registerUser, createListing, stay, holdBody,
  FakeGateway, checkoutSignature, webhookSignature, TestUser, Listing,
} from '../helpers';

let host: TestUser;
let guest: TestUser;
let gateway: FakeGateway;

beforeAll(async () => {
  await startTestApp();
  host = await registerUser('provider');
  guest = await registerUser();
});
afterAll(stopTestApp);
beforeEach(() => { gateway = new FakeGateway().install(); });

const booking = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id } });
const paymentFor = (orderId: string) => prisma.payment.findUniqueOrThrow({ where: { providerOrderId: orderId } });

const holdAndOrder = async (opts: { policy?: 'flexible' | 'moderate' | 'strict'; startIn?: number; units?: number; user?: TestUser } = {}) => {
  const user = opts.user ?? guest;
  const listing = await createListing(host.id, { policy: opts.policy, units: opts.units ?? 1 });
  const interval = stay(opts.startIn ?? 3, 2);
  const held = await api().post(`${API}/bookings/hold`).set(auth(user)).send(holdBody(listing, interval));
  expect(held.status).toBe(201);
  const bookingId: string = held.body.data.booking.id;
  const order = await api().post(`${API}/payments/order`).set(auth(user)).send({ bookingId });
  expect(order.status).toBe(201);
  return { bookingId, listing, interval, order: order.body.data };
};

const sendWebhook = (event: object, eventId: string, signature?: string) => {
  const body = JSON.stringify(event);
  return api().post(`${API}/payments/webhook`)
    .set('Content-Type', 'application/json')
    .set('X-Razorpay-Event-Id', eventId)
    .set('X-Razorpay-Signature', signature ?? webhookSignature(body))
    .send(body);
};

const paymentEvent = (type: string, p: { id: string; orderId: string; amountPaise: number }, status: string) => ({
  event: type,
  payload: { payment: { entity: { id: p.id, order_id: p.orderId, amount: p.amountPaise, currency: 'INR', status, method: 'upi' } } },
});

const verify = (order: { orderId: string }, paymentId: string, signature?: string) =>
  api().post(`${API}/payments/verify`).set(auth(guest)).send({
    razorpay_order_id: order.orderId, razorpay_payment_id: paymentId,
    razorpay_signature: signature ?? checkoutSignature(order.orderId, paymentId),
  });

describe('order creation', () => {
  it('creates one Razorpay order for the server-quoted amount and reuses it on retry', async () => {
    const { bookingId, order } = await holdAndOrder();
    const b = await booking(bookingId);
    expect(order).toMatchObject({ amountPaise: b.totalPaise, keyId: 'rzp_test_fake', provider: 'razorpay' });
    expect(b.status).toBe('pending_payment');
    const again = await api().post(`${API}/payments/order`).set(auth(guest)).send({ bookingId });
    expect(again.body.data.orderId).toBe(order.orderId);
    expect(gateway.orders.size).toBe(1);
  });
});

describe('checkout verification', () => {
  it('rejects an invalid signature', async () => {
    const { order, bookingId } = await holdAndOrder();
    const paid = gateway.pay(order.orderId);
    expect((await verify(order, paid.id, 'f'.repeat(64))).status).toBe(400);
    expect((await booking(bookingId)).status).toBe('pending_payment');
  });

  it('confirms from provider state, idempotently', async () => {
    const { order, bookingId } = await holdAndOrder();
    const paid = gateway.pay(order.orderId);
    expect((await verify(order, paid.id)).body.data.outcome).toBe('confirmed');
    expect((await verify(order, paid.id)).body.data.outcome).toBe('already_confirmed');
    const b = await booking(bookingId);
    const p = await paymentFor(order.orderId);
    expect(b).toMatchObject({ status: 'confirmed', confirmedPaymentId: p.id });
    expect(p.status).toBe('captured');
  });

  it('captures an authorized payment before confirming', async () => {
    const { order, bookingId } = await holdAndOrder();
    const paid = gateway.pay(order.orderId, { status: 'authorized' });
    await verify(order, paid.id);
    expect(gateway.payments.get(paid.id)!.status).toBe('captured');
    expect((await booking(bookingId)).status).toBe('confirmed');
  });
});

describe('webhooks', () => {
  it('rejects an unsigned webhook', async () => {
    const { order, bookingId } = await holdAndOrder();
    const paid = gateway.pay(order.orderId);
    expect((await sendWebhook(paymentEvent('payment.captured', paid, 'captured'), 'evt_forged', 'bad')).status).toBe(400);
    expect((await booking(bookingId)).status).toBe('pending_payment');
  });

  it('confirms when the browser closed and processes a duplicate event once', async () => {
    const { order, bookingId } = await holdAndOrder();
    const paid = gateway.pay(order.orderId);
    const event = paymentEvent('payment.captured', paid, 'captured');
    expect((await sendWebhook(event, 'evt_dup_1')).status).toBe(200);
    expect((await sendWebhook(event, 'evt_dup_1')).body.duplicate).toBe(true);
    expect(await prisma.webhookEvent.count({ where: { eventId: 'evt_dup_1' } })).toBe(1);
    expect((await booking(bookingId)).status).toBe('confirmed');

    expect((await sendWebhook(paymentEvent('order.paid', paid, 'captured'), 'evt_dup_2')).status).toBe(200);
    expect(await prisma.refund.count({ where: { bookingId } })).toBe(0);
    expect(await prisma.payment.count({ where: { bookingId } })).toBe(1);
  });

  it('an out-of-order payment.failed never regresses a capture', async () => {
    const { order, bookingId } = await holdAndOrder();
    const paid = gateway.pay(order.orderId);
    await sendWebhook(paymentEvent('payment.captured', paid, 'captured'), 'evt_ooo_1');
    await sendWebhook(paymentEvent('payment.failed', paid, 'failed'), 'evt_ooo_2');
    expect((await paymentFor(order.orderId)).status).toBe('captured');
    expect((await booking(bookingId)).status).toBe('confirmed');
  });

  it('a failed attempt keeps the hold so the customer can retry', async () => {
    const { order, bookingId } = await holdAndOrder();
    const failed = gateway.pay(order.orderId, { status: 'failed' });
    await sendWebhook(paymentEvent('payment.failed', failed, 'failed'), 'evt_fail_1');
    expect((await paymentFor(order.orderId)).status).toBe('failed');
    expect((await booking(bookingId)).status).toBe('pending_payment');
    const retry = gateway.pay(order.orderId);
    await sendWebhook(paymentEvent('payment.captured', retry, 'captured'), 'evt_fail_2');
    expect((await booking(bookingId)).status).toBe('confirmed');
  });

  it('does not confirm when the captured amount differs from the quote', async () => {
    const { order, bookingId } = await holdAndOrder();
    const paid = gateway.pay(order.orderId, { amountPaise: 100 });
    await sendWebhook(paymentEvent('payment.captured', paid, 'captured'), 'evt_mismatch');
    const p = await paymentFor(order.orderId);
    expect(p.mismatchReason).not.toBeNull();
    expect(p.status).toBe('created');
    expect((await booking(bookingId)).status).toBe('pending_payment');
  });
});

describe('late payment after hold expiry (plan §6.4)', () => {
  const lapseAndSweep = async (bookingId: string) => {
    await prisma.booking.update({ where: { id: bookingId }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await prisma.booking.updateMany({ where: { id: bookingId }, data: { status: 'expired', expiredAt: new Date() } });
  };

  it('confirms when a unit is still free', async () => {
    const { order, bookingId } = await holdAndOrder();
    await lapseAndSweep(bookingId);
    const paid = gateway.pay(order.orderId);
    await sendWebhook(paymentEvent('payment.captured', paid, 'captured'), 'evt_late_ok');
    expect(await booking(bookingId)).toMatchObject({ status: 'confirmed', confirmedAfterExpiry: true });
    expect(await prisma.refund.count({ where: { bookingId } })).toBe(0);
  });

  it('refunds in full when someone else took the room, and never double-confirms', async () => {
    const other = await registerUser();
    const { order, bookingId, listing, interval } = await holdAndOrder();
    await lapseAndSweep(bookingId);
    const rival = await api().post(`${API}/bookings/hold`).set(auth(other)).send(holdBody(listing as Listing, interval));
    expect(rival.status).toBe(201);

    const paid = gateway.pay(order.orderId);
    await sendWebhook(paymentEvent('payment.captured', paid, 'captured'), 'evt_late_taken');
    expect((await booking(bookingId)).status).toBe('expired');
    expect(await prisma.refund.findFirst({ where: { bookingId } })).toMatchObject({ reason: 'late_payment_unavailable', status: 'processed', amountPaise: paid.amountPaise });
    expect((await paymentFor(order.orderId)).status).toBe('refunded');
    expect((await booking(rival.body.data.booking.id)).status).toBe('held');
  });
});

describe('cancellation refunds', () => {
  const payAndConfirm = async (order: { orderId: string }) => {
    const paid = gateway.pay(order.orderId);
    await verify(order, paid.id);
  };

  it('refunds per policy and frees the room', async () => {
    const { order, bookingId, listing, interval } = await holdAndOrder({ policy: 'moderate', startIn: 3 }); // 50% band
    await payAndConfirm(order);
    const res = await api().post(`${API}/bookings/${bookingId}/cancel`).set(auth(guest)).send({ reason: 'Plans changed' });
    expect(res.status).toBe(200);
    const b = await booking(bookingId);
    expect(b.status).toBe('cancelled');
    expect(b.refundPaise).toBe(Math.floor(b.totalPaise / 2));
    expect(res.body.data.refund).toMatchObject({ status: 'processed', amountPaise: b.refundPaise });
    expect((await paymentFor(order.orderId)).status).toBe('partially_refunded');

    const other = await registerUser();
    expect((await api().post(`${API}/bookings/hold`).set(auth(other)).send(holdBody(listing as Listing, interval))).status).toBe(201);
  });

  it('retries a failed provider refund without refunding twice', async () => {
    const { order, bookingId } = await holdAndOrder({ policy: 'flexible' });
    await payAndConfirm(order);
    gateway.nextRefundFailure = 'throw-after-create';
    const res = await api().post(`${API}/bookings/${bookingId}/cancel`).set(auth(guest)).send({ reason: 'Sick' });
    expect(res.body.data.refund.status).toBe('failed');

    expect(await refundService.reconcile()).toBe(1);
    expect((await prisma.refund.findFirstOrThrow({ where: { bookingId } })).status).toBe('processed');
    expect(gateway.refunds.size).toBe(1);
  });
});

describe('reconciliation', () => {
  it('confirms a captured payment whose callback and webhook were both lost', async () => {
    const { order, bookingId } = await holdAndOrder();
    gateway.pay(order.orderId);
    await prisma.payment.update({ where: { providerOrderId: order.orderId }, data: { createdAt: new Date(Date.now() - 5 * 60_000) } });
    expect(await paymentService.reconcilePending()).toBe(1);
    expect((await booking(bookingId)).status).toBe('confirmed');
  });
});

describe('without Razorpay keys', () => {
  it('runs the same capture path in simulation mode', async () => {
    setPaymentGateway(null);
    const { order, bookingId } = await holdAndOrder();
    expect(order.provider).toBe('simulated');
    const res = await api().post(`${API}/payments/simulate-success`).set(auth(guest)).send({ bookingId });
    expect(res.body.data.outcome).toBe('confirmed');
    expect((await booking(bookingId)).status).toBe('confirmed');
  });
});

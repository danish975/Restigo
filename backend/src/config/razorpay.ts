import crypto from 'crypto';
import Razorpay from 'razorpay';
import env from './environment';

/**
 * Payment gateway boundary. Services talk to this interface, never to the SDK directly, so
 * tests can substitute a fake and a second provider could be added later.
 * All amounts are integer paise.
 */
export interface GatewayPayment {
  id: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  method?: string;
  errorDescription?: string;
}

export interface GatewayRefund {
  id: string;
  paymentId: string;
  amountPaise: number;
  status: 'pending' | 'processed' | 'failed';
  notes: Record<string, string>;
}

export interface PaymentGateway {
  readonly keyId: string;
  createOrder(input: {
    amountPaise: number; currency: string; receipt: string; notes: Record<string, string>;
  }): Promise<{ id: string; amountPaise: number; currency: string }>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  capturePayment(paymentId: string, amountPaise: number, currency: string): Promise<GatewayPayment>;
  fetchOrderPayments(orderId: string): Promise<GatewayPayment[]>;
  refund(paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<GatewayRefund>;
  fetchRefund(paymentId: string, refundId: string): Promise<GatewayRefund>;
  listRefunds(paymentId: string): Promise<GatewayRefund[]>;
}

export const toGatewayPayment = (p: any): GatewayPayment => ({
  id: p.id,
  orderId: p.order_id,
  amountPaise: Number(p.amount),
  currency: p.currency,
  status: p.status,
  method: p.method,
  errorDescription: p.error_description ?? undefined,
});

export const toGatewayRefund = (r: any): GatewayRefund => ({
  id: r.id,
  paymentId: r.payment_id,
  amountPaise: Number(r.amount),
  status: r.status,
  notes: (r.notes && typeof r.notes === 'object' ? r.notes : {}) as Record<string, string>,
});

class RazorpayGateway implements PaymentGateway {
  private readonly client: Razorpay;

  constructor(readonly keyId: string, keySecret: string) {
    this.client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  }

  async createOrder(input: { amountPaise: number; currency: string; receipt: string; notes: Record<string, string> }) {
    const order = await this.client.orders.create({
      amount: input.amountPaise,
      currency: input.currency,
      receipt: input.receipt.slice(0, 40), // Razorpay limit
      notes: input.notes,
    });
    return { id: order.id, amountPaise: Number(order.amount), currency: order.currency };
  }

  async fetchPayment(paymentId: string) {
    return toGatewayPayment(await this.client.payments.fetch(paymentId));
  }

  async capturePayment(paymentId: string, amountPaise: number, currency: string) {
    return toGatewayPayment(await this.client.payments.capture(paymentId, amountPaise, currency));
  }

  async fetchOrderPayments(orderId: string) {
    const result: any = await this.client.orders.fetchPayments(orderId);
    return (result.items ?? []).map(toGatewayPayment);
  }

  async refund(paymentId: string, amountPaise: number, notes: Record<string, string>) {
    return toGatewayRefund(await this.client.payments.refund(paymentId, { amount: amountPaise, notes }));
  }

  async fetchRefund(paymentId: string, refundId: string) {
    return toGatewayRefund(await this.client.payments.fetchRefund(paymentId, refundId));
  }

  async listRefunds(paymentId: string) {
    const result: any = await this.client.payments.fetchMultipleRefund(paymentId, { count: 100 });
    return (result.items ?? []).map(toGatewayRefund);
  }
}

let gateway: PaymentGateway | null | undefined;

/** The configured gateway, or null when Razorpay keys are not set. */
export const getPaymentGateway = (): PaymentGateway | null => {
  if (gateway === undefined) {
    gateway = env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET
      ? new RazorpayGateway(env.RAZORPAY_KEY_ID, env.RAZORPAY_KEY_SECRET)
      : null;
  }
  return gateway;
};

/** Test hook: replace the gateway (pass undefined to reset to the configured one). */
export const setPaymentGateway = (replacement: PaymentGateway | null | undefined): void => {
  gateway = replacement;
};

const hmacHex = (secret: string, payload: string | Buffer) =>
  crypto.createHmac('sha256', secret).update(payload).digest('hex');

const safeEqualHex = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Verifies the signature Razorpay Checkout returns to the browser:
 * HMAC-SHA256(order_id + "|" + payment_id, key_secret).
 */
export const verifyCheckoutSignature = (orderId: string, paymentId: string, signature: string): boolean => {
  if (!env.RAZORPAY_KEY_SECRET || !signature) return false;
  return safeEqualHex(hmacHex(env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`), signature);
};

/** Verifies a webhook: HMAC-SHA256(raw request body, webhook secret). */
export const verifyWebhookSignature = (rawBody: Buffer, signature: string): boolean => {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !signature) return false;
  return safeEqualHex(hmacHex(env.RAZORPAY_WEBHOOK_SECRET, rawBody), signature);
};

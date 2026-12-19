"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import Script from "next/script";
import Link from "next/link";
import { motion } from "framer-motion";
import { Clock, CheckCircle2, Shield, CreditCard, ChevronLeft, AlertCircle, Loader2, FlaskConical, XCircle } from "lucide-react";
import { Navbar } from "@/components/shared/navbar";
import { Footer } from "@/components/shared/footer";
import { useAuthStore } from "@/stores/auth-store";
import { formatPaise, formatDuration, formatInZone, newIdempotencyKey } from "@/lib/utils";
import { bookingAPI, paymentAPI, apiErrorMessage, apiStatus } from "@/lib/api";
import type { Booking, CaptureResult, PaymentOrder, Refund } from "@/types/booking";

interface RazorpayCheckout {
  open(): void;
  on(event: "payment.failed", cb: (res: { error?: { description?: string } }) => void): void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayCheckout;
  }
}

type View = "loading" | "pay" | "processing" | "confirmed" | "refunding" | "closed" | "error";

const PAYABLE = ["held", "pending_payment"];
const CONFIRMED = ["confirmed", "checked_in", "completed"];

const viewFor = (b: Booking, refunds: Refund[]): View =>
  CONFIRMED.includes(b.status) ? "confirmed" : PAYABLE.includes(b.status) ? "pay" : refunds.length ? "refunding" : "closed";

export default function BookingPage() {
  const router = useRouter();
  const { id: bookingId } = useParams<{ id: string }>();
  const { user } = useAuthStore();

  const [booking, setBooking] = useState<Booking | null>(null);
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [view, setView] = useState<View>("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [checkoutReady, setCheckoutReady] = useState(false);
  const [simulated, setSimulated] = useState(false);
  const orderKey = useRef(newIdempotencyKey());

  /** Re-reads the booking (the server is authoritative) and updates the page. */
  const load = useCallback(async (keepProcessing = false): Promise<Booking | null> => {
    try {
      const { data } = await bookingAPI.getById(bookingId);
      const b: Booking = data.data.booking;
      const r: Refund[] = data.data.refunds || [];
      setBooking(b);
      setRefunds(r);
      const next = viewFor(b, r);
      setView((v) => (keepProcessing && v === "processing" && next === "pay" ? v : next));
      return b;
    } catch (err) {
      setMessage(apiStatus(err) === 404 ? "We couldn't find this booking." : "Could not load the booking. Please refresh.");
      setView("error");
      return null;
    }
  }, [bookingId]);

  useEffect(() => {
    if (!localStorage.getItem("accessToken")) {
      router.push("/login?redirect=" + encodeURIComponent(`/booking/${bookingId}`));
      return;
    }
    let active = true;
    bookingAPI.getById(bookingId)
      .then(({ data }) => {
        if (!active) return;
        setBooking(data.data.booking);
        setRefunds(data.data.refunds || []);
        setView(viewFor(data.data.booking, data.data.refunds || []));
      })
      .catch((err) => {
        if (!active) return;
        setMessage(apiStatus(err) === 404 ? "We couldn't find this booking." : "Could not load the booking. Please refresh.");
        setView("error");
      });
    return () => { active = false; };
  }, [bookingId, router]);

  // Clock for the hold countdown; remaining time is derived from the server's holdExpiresAt
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  const timeLeft = booking?.holdExpiresAt
    ? Math.max(0, Math.floor((new Date(booking.holdExpiresAt).getTime() - now) / 1000))
    : 0;

  /** After payment, the webhook may confirm before or after the browser's verify call; poll briefly. */
  const awaitConfirmation = useCallback(async () => {
    for (let i = 0; i < 15; i++) {
      const b = await load(true);
      if (!b || !PAYABLE.includes(b.status)) return;
      await new Promise((r) => setTimeout(r, 2000));
    }
    setMessage("We're still waiting for the payment provider. You'll be notified when the booking is confirmed.");
    setView("pay");
  }, [load]);

  const applyResult = useCallback(async (result: CaptureResult) => {
    if (result.outcome === "refund_required") {
      setMessage("Your payment went through, but this slot was no longer available. A full refund has been started.");
    } else if (result.outcome === "mismatch") {
      setMessage("The payment amount didn't match your booking. Our team has been alerted and will contact you.");
    }
    const latest = await load();
    if (latest && PAYABLE.includes(latest.status)) setView("pay");
  }, [load]);

  const handlePay = async () => {
    if (!booking) return;
    setMessage(null);
    setView("processing");
    let order: PaymentOrder;
    try {
      const { data } = await paymentAPI.createOrder(booking.id, orderKey.current);
      order = data.data;
    } catch (err) {
      setMessage(apiErrorMessage(err, "Could not start payment. Please try again."));
      setView("pay");
      return;
    }

    if (order.provider === "simulated") {
      setSimulated(true);
      setView("pay");
      return;
    }

    if (!window.Razorpay || !order.keyId) {
      setMessage("The payment window failed to load. Check your connection and try again.");
      setView("pay");
      return;
    }

    const checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amountPaise,
      currency: order.currency,
      name: "RESTIGO",
      description: `Booking ${order.bookingCode}`,
      prefill: user ? { name: `${user.firstName} ${user.lastName}`, email: user.email } : undefined,
      theme: { color: "#14b8a6" },
      // Razorpay returns signed ids; the server verifies them and asks Razorpay for the real status.
      handler: async (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        try {
          const { data } = await paymentAPI.verify(response);
          await applyResult(data.data);
        } catch {
          await awaitConfirmation(); // the signed webhook can still confirm it
        }
      },
      modal: {
        ondismiss: () => {
          setView("pay");
          load();
        },
      },
    });
    checkout.on("payment.failed", (res) => {
      setMessage(res?.error?.description || "Payment failed. You can try again while your hold lasts.");
      setView("pay");
    });
    checkout.open();
  };

  const handleSimulate = async () => {
    if (!booking) return;
    setView("processing");
    try {
      const { data } = await paymentAPI.simulateSuccess(booking.id);
      await applyResult(data.data);
    } catch (err) {
      setMessage(apiErrorMessage(err, "Simulated payment failed."));
      setView("pay");
    }
  };

  const handleCancelHold = async () => {
    if (!booking || !confirm("Release this hold? The slots become available to others.")) return;
    try {
      await bookingAPI.cancel(booking.id, "Released by guest before payment");
      router.push(`/property/${booking.property?.slug ?? ""}`);
    } catch (err) {
      setMessage(apiErrorMessage(err, "Could not release the hold."));
    }
  };

  const shell = (content: React.ReactNode) => (
    <div className="min-h-screen flex flex-col bg-[hsl(var(--background))]">
      <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" onReady={() => setCheckoutReady(true)} />
      <Navbar />
      {content}
      <Footer />
    </div>
  );

  if (view === "loading" || !booking) {
    return shell(
      <main className="flex-1 flex items-center justify-center pt-16">
        {view === "error" ? (
          <div className="text-center p-8 max-w-md">
            <AlertCircle className="mx-auto h-12 w-12 text-destructive mb-4" />
            <p className="text-[hsl(var(--muted-foreground))] mb-6">{message}</p>
            <Link href="/search" className="px-6 py-2 rounded-xl bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] font-medium">Back to Search</Link>
          </div>
        ) : (
          <Loader2 className="h-8 w-8 animate-spin text-[hsl(var(--primary))]" />
        )}
      </main>
    );
  }

  const tz = booking.timezone || "Asia/Kolkata";
  const when = `${formatInZone(booking.startsAt, tz, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })} → ${formatInZone(booking.endsAt, tz, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  const propertyName = booking.property?.name ?? "Your stay";

  if (view === "confirmed" || view === "refunding" || view === "closed") {
    const confirmed = view === "confirmed";
    return shell(
      <main className="flex-1 flex items-center justify-center pt-16">
        <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} className="text-center p-8 max-w-md">
          <div className={`mx-auto w-20 h-20 rounded-full flex items-center justify-center mb-6 ${confirmed ? "bg-emerald-500/10" : "bg-amber-500/10"}`}>
            {confirmed ? <CheckCircle2 className="w-10 h-10 text-emerald-500" /> : <XCircle className="w-10 h-10 text-amber-500" />}
          </div>
          <h1 className="text-3xl font-bold mb-3">
            {confirmed ? "Booking confirmed" : booking.status === "cancelled" ? "Booking cancelled" : "Hold expired"}
          </h1>
          <p className="text-[hsl(var(--muted-foreground))] mb-2">{propertyName} · {when}</p>
          <p className="font-mono text-sm mb-6">{booking.bookingCode}</p>
            {confirmed && booking.paymentMethod === "pay_at_hotel" && <p className="rounded-xl bg-[hsl(var(--secondary))] px-4 py-3 text-sm mb-6">Payment: Pay at Hotel. Settle your bill at the property during your stay.</p>}
          {message && <p className="text-sm mb-4">{message}</p>}
          {refunds.map((r) => (
            <p key={r.id} className="text-sm text-[hsl(var(--muted-foreground))] mb-2">
              Refund {formatPaise(r.amountPaise)} — {r.status === "processed" ? "processed" : "in progress"}
            </p>
          ))}
          {!confirmed && !refunds.length && <p className="text-sm text-[hsl(var(--muted-foreground))] mb-4">No payment was taken for this booking.</p>}
          <div className="flex gap-3 justify-center">
            <Link href="/dashboard/bookings" className="px-5 py-2 rounded-xl bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] font-medium">My bookings</Link>
            {!confirmed && booking.property?.slug && (
              <Link href={`/property/${booking.property.slug}`} className="px-5 py-2 rounded-xl border border-[hsl(var(--border))] font-medium">Book again</Link>
            )}
          </div>
        </motion.div>
      </main>
    );
  }

  const minutes = Math.floor(timeLeft / 60);
  const seconds = timeLeft % 60;
  const expired = timeLeft <= 0;

  return shell(
    <main className="flex-1 pt-24 pb-12 px-4 sm:px-6 lg:px-8 max-w-5xl mx-auto w-full">
      <button onClick={() => router.back()} className="flex items-center text-sm text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] mb-8 transition-colors">
        <ChevronLeft className="w-4 h-4 mr-1" /> Back
      </button>

      <div className="grid md:grid-cols-3 gap-8">
        <div className="md:col-span-2 space-y-6">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold mb-2">Complete your booking</h1>
            <div className={`flex items-center p-3 rounded-lg border ${expired ? "bg-destructive/10 text-destructive border-destructive/20" : "bg-amber-500/10 text-amber-600 border-amber-500/20"}`}>
              <Clock className={`w-5 h-5 mr-3 ${expired ? "" : "animate-pulse"}`} />
              <span className="font-medium">
                {expired
                  ? "Your hold has expired. Go back to pick your slot again."
                  : `We're holding this room for you. Complete payment in ${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.`}
              </span>
            </div>
          </div>

          <div className="p-6 rounded-2xl bg-[hsl(var(--card))] border border-[hsl(var(--border))]">
            <h2 className="text-lg font-semibold mb-3">{propertyName}</h2>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div><span className="text-[hsl(var(--muted-foreground))]">Booking code</span><p className="font-mono font-semibold">{booking.bookingCode}</p></div>
              <div><span className="text-[hsl(var(--muted-foreground))]">Room</span><p className="font-medium">{booking.room?.name ?? "—"}</p></div>
              <div><span className="text-[hsl(var(--muted-foreground))]">When</span><p className="font-medium">{when}</p></div>
              <div><span className="text-[hsl(var(--muted-foreground))]">Duration</span><p className="font-medium">{formatDuration(booking.totalDurationMinutes)}</p></div>
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))] mt-3">Times shown in the property&apos;s timezone ({tz}).</p>
          </div>

          <div className="p-6 rounded-2xl bg-[hsl(var(--card))] border border-[hsl(var(--border))]">
            <h2 className="text-xl font-semibold mb-4">Payment</h2>
            <div className="p-4 rounded-xl border-2 border-[hsl(var(--primary))] bg-[hsl(var(--primary)/0.05)] flex items-center gap-4">
              <CreditCard className="w-6 h-6 text-[hsl(var(--primary))]" />
              <div>
                <div className="font-medium">UPI, cards, netbanking & wallets</div>
                <div className="text-sm text-[hsl(var(--muted-foreground))]">Processed securely by Razorpay</div>
              </div>
            </div>

            {message && (
              <div className="mt-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm border border-destructive/20 flex items-start gap-2">
                <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" /><span>{message}</span>
              </div>
            )}

            {simulated ? (
              <div className="mt-6 p-4 rounded-xl border border-dashed border-amber-500/50 bg-amber-500/5">
                <p className="text-sm mb-3 flex items-center gap-2"><FlaskConical className="h-4 w-4 text-amber-600" /> Razorpay keys aren&apos;t configured on this server, so payments are simulated. No money moves.</p>
                <button onClick={handleSimulate} disabled={expired || view === "processing"} className="w-full py-3 rounded-xl bg-amber-500 text-white font-semibold disabled:opacity-50 flex items-center justify-center">
                  {view === "processing" ? <Loader2 className="h-5 w-5 animate-spin" /> : <>Simulate successful payment of {formatPaise(booking.pricing.totalPaise)}</>}
                </button>
              </div>
            ) : (
              <button
                onClick={handlePay}
                disabled={expired || view === "processing"}
                title={checkoutReady ? undefined : "Loading the payment window…"}
                className="w-full mt-6 py-4 rounded-xl bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] font-semibold flex items-center justify-center disabled:opacity-50 transition-all"
              >
                {view === "processing" ? <Loader2 className="h-5 w-5 animate-spin" /> : <>Pay {formatPaise(booking.pricing.totalPaise)}</>}
              </button>
            )}

            <div className="flex items-center justify-between mt-4 text-xs text-[hsl(var(--muted-foreground))]">
              <span className="flex items-center gap-2"><Shield className="w-4 h-4" /> Confirmed only after the server verifies your payment.</span>
              <button onClick={handleCancelHold} className="underline hover:text-[hsl(var(--foreground))]">Release hold</button>
            </div>
          </div>
        </div>

        <div className="md:col-span-1">
          <div className="p-6 rounded-2xl bg-[hsl(var(--card))] border border-[hsl(var(--border))] sticky top-24">
            <h3 className="font-semibold mb-4">Price breakdown</h3>
            <div className="space-y-3 text-sm">
              {booking.pricing.items.map((item, i) => (
                <div key={i} className={`flex justify-between gap-3 ${item.type === "discount" ? "text-emerald-500" : ""}`}>
                  <span className="text-[hsl(var(--muted-foreground))]">{item.description}</span>
                  <span className="whitespace-nowrap">{formatPaise(item.amountPaise)}</span>
                </div>
              ))}
              <div className="border-t border-[hsl(var(--border))] pt-3 mt-3 flex justify-between font-semibold text-base">
                <span>Total</span><span>{formatPaise(booking.pricing.totalPaise)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

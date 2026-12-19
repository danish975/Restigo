"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock, ArrowRight, Loader2 } from "lucide-react";
import api, { bookingAPI, apiErrorMessage } from "@/lib/api";
import { formatPaise, formatDuration, formatInZone } from "@/lib/utils";
import { BOOKING_STATUS_LABEL, type Booking } from "@/types/booking";

const STATUS_STYLE: Record<string, string> = {
  confirmed: "bg-emerald-500/10 text-emerald-500",
  checked_in: "bg-emerald-500/10 text-emerald-500",
  completed: "bg-blue-500/10 text-blue-500",
  held: "bg-amber-500/10 text-amber-600",
  pending_payment: "bg-amber-500/10 text-amber-600",
  cancelled: "bg-destructive/10 text-destructive",
  expired: "bg-[hsl(var(--secondary))] text-[hsl(var(--muted-foreground))]",
  no_show: "bg-destructive/10 text-destructive",
};

interface UserStats {
  activeBookings: number; completedBookings: number; cancelledBookings: number; totalSpentPaise: number;
}
interface PageData { stats: UserStats; bookings: Booking[]; pages: number }

const fetchPage = async (page: number): Promise<PageData> => {
  const [overview, list] = await Promise.all([
    api.get("/dashboard/user/overview"),
    bookingAPI.list({ page, limit: 10 }),
  ]);
  return {
    stats: overview.data.data.stats,
    bookings: list.data.data.bookings,
    pages: list.data.data.pagination.pages || 1,
  };
};

export default function UserBookingsPage() {
  const [data, setData] = useState<PageData | null>(null);
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchPage(page)
      .then((d) => { if (active) setData(d); })
      .catch(() => { if (active) setNotice("Could not load your bookings."); });
    return () => { active = false; };
  }, [page, reload]);

  const cancel = async (booking: Booking) => {
    const prompt = booking.status === "confirmed"
      ? "Cancel this stay? Any refund follows the property's cancellation policy."
      : "Release this hold?";
    if (!confirm(prompt)) return;
    setBusyId(booking.id);
    setNotice(null);
    try {
      const { data } = await bookingAPI.cancel(booking.id, "Cancelled by guest");
      const refund = data.data.refund;
      setNotice(refund
        ? `Cancelled. Refund of ${formatPaise(refund.amountPaise)} ${refund.status === "processed" ? "processed" : "started"} (${data.data.refundRule}).`
        : `Cancelled. ${data.data.refundRule ?? ""}`);
      setReload((n) => n + 1);
    } catch (err) {
      setNotice(apiErrorMessage(err, "Could not cancel this booking."));
    } finally {
      setBusyId(null);
    }
  };

  if (!data) return <div className="animate-pulse">{notice ?? "Loading your bookings…"}</div>;
  const { stats, bookings, pages } = data;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold mb-2">My Bookings</h1>
        <p className="text-[hsl(var(--muted-foreground))]">Manage your upcoming and past stays.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Active", value: stats.activeBookings },
          { label: "Completed", value: stats.completedBookings },
          { label: "Total spent", value: formatPaise(stats.totalSpentPaise ?? 0) },
          { label: "Cancelled", value: stats.cancelledBookings },
        ].map((stat) => (
          <div key={stat.label} className="p-4 rounded-xl bg-[hsl(var(--card))] border border-[hsl(var(--border))]">
            <div className="text-sm text-[hsl(var(--muted-foreground))] mb-1">{stat.label}</div>
            <div className="text-2xl font-bold">{stat.value}</div>
          </div>
        ))}
      </div>

      {notice && <div className="p-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-sm">{notice}</div>}

      <div className="space-y-4">
        {bookings.map((booking) => {
          const tz = booking.timezone || "Asia/Kolkata";
          const payable = ["held", "pending_payment"].includes(booking.status);
          const cancellable = payable || (booking.status === "confirmed" && new Date(booking.startsAt) > new Date());
          return (
            <div key={booking.id} className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6 p-4 rounded-xl bg-[hsl(var(--card))] border border-[hsl(var(--border))]">
              <div className="w-full sm:w-24 h-24 rounded-lg bg-[hsl(var(--secondary))] overflow-hidden shrink-0">
                {booking.property?.images?.[0]
                  ? <img src={booking.property.images[0]} alt="" className="w-full h-full object-cover" />
                  : <div className="w-full h-full bg-[hsl(var(--primary)/0.1)]" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLE[booking.status] ?? ""}`}>
                    {BOOKING_STATUS_LABEL[booking.status] ?? booking.status}
                  </span>
                  <span className="text-xs text-[hsl(var(--muted-foreground))] font-mono">{booking.bookingCode}</span>
                </div>
                <h3 className="font-semibold text-lg truncate">{booking.property?.name || "Property"}</h3>
                <div className="flex flex-wrap items-center gap-4 text-sm text-[hsl(var(--muted-foreground))] mt-1">
                  <span className="flex items-center gap-1">
                    <Clock className="w-4 h-4" />
                    {formatInZone(booking.startsAt, tz, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}
                  </span>
                  <span>{formatDuration(booking.totalDurationMinutes)}</span>
                  {booking.cancellation?.refundPaise ? <span>Refund {formatPaise(booking.cancellation.refundPaise)}</span> : null}
                </div>
              </div>
              <div className="sm:text-right space-y-2">
                <div className="font-bold text-lg">{formatPaise(booking.pricing.totalPaise)}</div>
                <div className="flex sm:justify-end gap-3 text-sm">
                  {payable && (
                    <Link href={`/booking/${booking.id}`} className="text-[hsl(var(--primary))] hover:underline flex items-center gap-1">
                      Pay now <ArrowRight className="w-3 h-3" />
                    </Link>
                  )}
                  {cancellable && (
                    <button onClick={() => cancel(booking)} disabled={busyId === booking.id} className="text-destructive hover:underline flex items-center gap-1 disabled:opacity-50">
                      {busyId === booking.id && <Loader2 className="w-3 h-3 animate-spin" />}
                      {payable ? "Release" : "Cancel"}
                    </button>
                  )}
                  {!payable && (
                    <Link href={`/booking/${booking.id}`} className="text-[hsl(var(--primary))] hover:underline">Details</Link>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {bookings.length === 0 && (
          <div className="text-center py-12 text-[hsl(var(--muted-foreground))] bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl">
            No bookings yet. <Link href="/search" className="text-[hsl(var(--primary))] hover:underline">Find a place to stay</Link>.
          </div>
        )}
      </div>

      {pages > 1 && (
        <div className="flex justify-center gap-2">
          <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-3 py-1.5 rounded-lg border border-[hsl(var(--border))] disabled:opacity-40">Previous</button>
          <span className="px-3 py-1.5 text-sm">Page {page} of {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="px-3 py-1.5 rounded-lg border border-[hsl(var(--border))] disabled:opacity-40">Next</button>
        </div>
      )}
    </div>
  );
}

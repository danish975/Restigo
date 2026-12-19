"use client";

import { useEffect, useState } from "react";
import { PieChart, Building, CreditCard, CalendarCheck, Loader2 } from "lucide-react";
import { hostAPI, apiErrorMessage } from "@/lib/api";
import { formatPaise, formatInZone } from "@/lib/utils";
import { BOOKING_STATUS_LABEL, type Booking, type BookingStatus } from "@/types/booking";

const FILTERS: Array<{ label: string; status?: BookingStatus }> = [
  { label: "All" }, { label: "Confirmed", status: "confirmed" }, { label: "Checked in", status: "checked_in" },
  { label: "Completed", status: "completed" }, { label: "Cancelled", status: "cancelled" },
];

interface HostStats {
  revenuePaise: number; activeBookings: number; totalProperties: number; pendingProperties: number; totalRooms: number;
}
interface HostData { stats: HostStats; upcoming: Booking[]; bookings: Booking[] }

const fetchHostData = async (status?: BookingStatus): Promise<HostData> => {
  const [overview, list] = await Promise.all([hostAPI.overview(), hostAPI.bookings({ status, limit: 50 })]);
  return {
    stats: overview.data.data.stats,
    upcoming: overview.data.data.upcomingCheckins,
    bookings: list.data.data.bookings,
  };
};

export default function ProviderDashboardPage() {
  const [data, setData] = useState<HostData | null>(null);
  const [filter, setFilter] = useState<BookingStatus | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchHostData(filter)
      .then((d) => { if (active) setData(d); })
      .catch(() => { if (active) setNotice("Could not load your dashboard."); });
    return () => { active = false; };
  }, [filter, reload]);

  const act = async (booking: Booking, action: "checkIn" | "checkOut" | "noShow") => {
    setBusy(`${booking.id}:${action}`);
    setNotice(null);
    try {
      await hostAPI[action](booking.id);
      setReload((n) => n + 1);
    } catch (err) {
      setNotice(apiErrorMessage(err, "That action isn't allowed right now."));
    } finally {
      setBusy(null);
    }
  };

  const actions = (booking: Booking) => {
    const button = (action: "checkIn" | "checkOut" | "noShow", label: string, style: string) => (
      <button
        key={action}
        onClick={() => act(booking, action)}
        disabled={busy !== null}
        className={`px-2.5 py-1 rounded-lg text-xs font-medium disabled:opacity-50 ${style}`}
      >
        {busy === `${booking.id}:${action}` ? <Loader2 className="w-3 h-3 animate-spin" /> : label}
      </button>
    );
    if (booking.status === "confirmed") {
      return [
        button("checkIn", "Check in", "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"),
        new Date(booking.startsAt) <= new Date() && button("noShow", "No-show", "border border-[hsl(var(--border))]"),
      ];
    }
    if (booking.status === "checked_in") return [button("checkOut", "Check out", "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]")];
    return null;
  };

  const row = (booking: Booking) => {
    const tz = booking.timezone || booking.property?.timezone || "Asia/Kolkata";
    return (
      <tr key={booking.id} className="hover:bg-[hsl(var(--secondary)/0.5)] transition-colors">
        <td className="p-4">
          <div className="font-medium">{booking.user?.firstName} {booking.user?.lastName}</div>
          <div className="text-xs text-[hsl(var(--muted-foreground))] font-mono">{booking.bookingCode}</div>
        </td>
        <td className="p-4">
          <div>{booking.property?.name}</div>
          <div className="text-xs text-[hsl(var(--muted-foreground))]">{booking.room?.name}</div>
        </td>
        <td className="p-4">
          <div className="font-medium">{formatInZone(booking.startsAt, tz, { day: "numeric", month: "short" })}</div>
          <div className="text-[hsl(var(--muted-foreground))]">
            {formatInZone(booking.startsAt, tz, { hour: "2-digit", minute: "2-digit", hour12: false })}–{formatInZone(booking.endsAt, tz, { hour: "2-digit", minute: "2-digit", hour12: false })}
          </div>
        </td>
        <td className="p-4">{formatPaise(booking.pricing.totalPaise)}</td>
        <td className="p-4"><span className="px-2 py-1 rounded-full bg-[hsl(var(--secondary))] text-xs font-medium">{BOOKING_STATUS_LABEL[booking.status] ?? booking.status}</span></td>
        <td className="p-4"><div className="flex justify-end gap-2">{actions(booking)}</div></td>
      </tr>
    );
  };

  const table = (items: Booking[], empty: string) => (
    <div className="bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="bg-[hsl(var(--secondary))] text-[hsl(var(--muted-foreground))]">
          <tr>
            <th className="p-4 font-medium">Guest</th>
            <th className="p-4 font-medium">Property / room</th>
            <th className="p-4 font-medium">Stay</th>
            <th className="p-4 font-medium">Amount</th>
            <th className="p-4 font-medium">Status</th>
            <th className="p-4 font-medium text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[hsl(var(--border))]">
          {items.map(row)}
          {items.length === 0 && <tr><td colSpan={6} className="p-8 text-center text-[hsl(var(--muted-foreground))]">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );

  if (!data) return <div className="animate-pulse">{notice ?? "Loading dashboard…"}</div>;
  const { stats, upcoming, bookings } = data;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold mb-2">Host Overview</h1>
        <p className="text-[hsl(var(--muted-foreground))]">Reservations, guest arrivals and revenue for your properties.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { icon: CreditCard, label: "Revenue", value: formatPaise(stats.revenuePaise), color: "text-emerald-500" },
          { icon: CalendarCheck, label: "Active bookings", value: stats.activeBookings, color: "text-blue-500" },
          { icon: Building, label: "Properties", value: `${stats.totalProperties}${stats.pendingProperties ? ` (${stats.pendingProperties} pending)` : ""}`, color: "text-violet-500" },
          { icon: PieChart, label: "Rooms", value: stats.totalRooms, color: "text-amber-500" },
        ].map((stat) => (
          <div key={stat.label} className="p-4 rounded-xl bg-[hsl(var(--card))] border border-[hsl(var(--border))] flex items-start gap-4">
            <div className={`p-3 rounded-lg bg-[hsl(var(--secondary))] ${stat.color}`}><stat.icon className="w-5 h-5" /></div>
            <div>
              <div className="text-sm text-[hsl(var(--muted-foreground))] mb-1">{stat.label}</div>
              <div className="text-xl font-bold">{stat.value}</div>
            </div>
          </div>
        ))}
      </div>

      {notice && <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive text-sm">{notice}</div>}

      <section>
        <h2 className="text-xl font-semibold mb-4">Upcoming & in-house guests</h2>
        {table(upcoming, "No upcoming check-ins.")}
      </section>

      <section>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="text-xl font-semibold">All reservations</h2>
          <div className="flex gap-2">
            {FILTERS.map((f) => (
              <button
                key={f.label}
                onClick={() => setFilter(f.status)}
                className={`px-3 py-1.5 rounded-lg text-sm border ${filter === f.status ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary)/0.08)]" : "border-[hsl(var(--border))]"}`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        {table(bookings, "No reservations match this filter.")}
      </section>
    </div>
  );
}

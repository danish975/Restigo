"use client";

import { useEffect, useState } from "react";
import { Users, Building, FileCheck, IndianRupee, RotateCcw, Loader2 } from "lucide-react";
import { adminAPI, apiErrorMessage } from "@/lib/api";
import { formatPaise } from "@/lib/utils";
import { BOOKING_STATUS_LABEL, type Booking } from "@/types/booking";

interface AdminStats {
  totalUsers: number; totalProviders: number; totalProperties: number; pendingProperties: number;
  totalBookings: number; grossPaise: number; refundedPaise: number;
}
interface PendingProperty {
  id: string; name: string;
  location?: { address?: string; city?: string };
  host?: { firstName?: string; lastName?: string; email?: string };
}
interface FailedRefund {
  id: string; amountPaise: number; attempts: number; lastError?: string;
  booking?: { bookingCode?: string }; user?: { email?: string };
}
interface Dashboard { stats: AdminStats; recent: Booking[]; pending: PendingProperty[]; refunds: FailedRefund[] }

const fetchDashboard = async (): Promise<Dashboard> => {
  const [overview, pendingRes, refundRes] = await Promise.all([
    adminAPI.overview(), adminAPI.pendingProperties(), adminAPI.refunds({ status: "failed" }),
  ]);
  return {
    stats: overview.data.data.stats,
    recent: overview.data.data.recentBookings,
    pending: pendingRes.data.data.properties,
    refunds: refundRes.data.data.refunds,
  };
};

export default function AdminDashboardPage() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchDashboard()
      .then((d) => { if (active) setDashboard(d); })
      .catch(() => { if (active) setNotice("Could not load the admin dashboard."); });
    return () => { active = false; };
  }, [reload]);

  const moderate = async (id: string, decision: "approve" | "reject") => {
    let reason = "";
    if (decision === "reject") {
      reason = prompt("Reason for rejection (shown to the host):")?.trim() ?? "";
      if (reason.length < 3) return;
    }
    setBusy(id);
    setNotice(null);
    try {
      if (decision === "approve") await adminAPI.approveProperty(id);
      else await adminAPI.rejectProperty(id, reason);
      setReload((n) => n + 1);
    } catch (err) {
      setNotice(apiErrorMessage(err, "Could not update the listing."));
    } finally {
      setBusy(null);
    }
  };

  if (!dashboard) return <div className="animate-pulse">{notice ?? "Loading admin dashboard…"}</div>;
  const { stats, recent, pending, refunds } = dashboard;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold mb-2">Platform Overview</h1>
        <p className="text-[hsl(var(--muted-foreground))]">Moderation queue, payments and recent activity.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { icon: IndianRupee, label: "Gross collected", value: formatPaise(stats.grossPaise) },
          { icon: RotateCcw, label: "Refunded", value: formatPaise(stats.refundedPaise) },
          { icon: Users, label: "Users / hosts", value: `${stats.totalUsers} / ${stats.totalProviders}` },
          { icon: Building, label: "Properties", value: `${stats.totalProperties}` },
          { icon: FileCheck, label: "Bookings", value: stats.totalBookings },
        ].map((stat) => (
          <div key={stat.label} className="p-4 rounded-xl bg-[hsl(var(--card))] border border-[hsl(var(--border))]">
            <div className="flex items-center gap-2 text-sm text-[hsl(var(--muted-foreground))] mb-2"><stat.icon className="w-4 h-4" />{stat.label}</div>
            <div className="text-2xl font-bold">{stat.value}</div>
          </div>
        ))}
      </div>

      {notice && <div className="p-3 rounded-lg border border-destructive/20 bg-destructive/10 text-destructive text-sm">{notice}</div>}

      <section>
        <h2 className="text-xl font-semibold mb-4">Listings awaiting approval ({pending.length})</h2>
        <div className="space-y-3">
          {pending.map((p) => (
            <div key={p.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-[hsl(var(--card))] border border-[hsl(var(--border))]">
              <div>
                <div className="font-semibold">{p.name}</div>
                <div className="text-sm text-[hsl(var(--muted-foreground))]">
                  {p.location?.address}, {p.location?.city} · Host: {p.host?.firstName} {p.host?.lastName} ({p.host?.email})
                </div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => moderate(p.id, "approve")} disabled={busy === p.id} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-white text-sm font-medium disabled:opacity-50">
                  {busy === p.id ? <Loader2 className="w-4 h-4 animate-spin" /> : "Approve"}
                </button>
                <button onClick={() => moderate(p.id, "reject")} disabled={busy === p.id} className="px-3 py-1.5 rounded-lg border border-destructive/40 text-destructive text-sm font-medium disabled:opacity-50">Reject</button>
              </div>
            </div>
          ))}
          {pending.length === 0 && <p className="text-sm text-[hsl(var(--muted-foreground))]">Nothing to review.</p>}
        </div>
      </section>

      {refunds.length > 0 && (
        <section>
          <h2 className="text-xl font-semibold mb-4 text-destructive">Failed refunds needing attention ({refunds.length})</h2>
          <div className="space-y-2 text-sm">
            {refunds.map((r) => (
              <div key={r.id} className="p-3 rounded-lg border border-destructive/20 bg-destructive/5 flex justify-between gap-3">
                <span>{r.booking?.bookingCode} · {r.user?.email} · {r.lastError}</span>
                <span className="font-medium">{formatPaise(r.amountPaise)} · {r.attempts} attempt(s)</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="text-xl font-semibold mb-4">Recent bookings</h2>
        <div className="bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[hsl(var(--secondary))] text-[hsl(var(--muted-foreground))]">
              <tr>
                <th className="p-4 font-medium">Booking</th>
                <th className="p-4 font-medium">Guest</th>
                <th className="p-4 font-medium">Property</th>
                <th className="p-4 font-medium">Amount</th>
                <th className="p-4 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--border))]">
              {recent.map((b) => (
                <tr key={b.id}>
                  <td className="p-4 font-mono text-xs">{b.bookingCode}</td>
                  <td className="p-4">{b.user?.firstName ?? "—"} {b.user?.lastName ?? ""}</td>
                  <td className="p-4">{b.property?.name ?? "—"}</td>
                  <td className="p-4 font-medium">{formatPaise(b.pricing?.totalPaise ?? 0)}</td>
                  <td className="p-4"><span className="px-2 py-1 rounded-full text-xs font-medium bg-[hsl(var(--secondary))]">{BOOKING_STATUS_LABEL[b.status] ?? b.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

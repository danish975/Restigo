"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { MapPin, CalendarDays, Clock3, Users, Search, Minus, Plus } from "lucide-react";
import { DURATIONS } from "./data";
import { cn } from "@/lib/utils";

const pad = (n: number) => String(n).padStart(2, "0");
const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** 30-minute arrival slots, 00:00 → 23:30. */
const TIME_SLOTS = Array.from({ length: 48 }, (_, i) => {
  const h = Math.floor(i / 2);
  const m = i % 2 ? 30 : 0;
  const value = `${pad(h)}:${pad(m)}`;
  const label = `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
  return { value, label };
});

interface Defaults {
  date: string;
  time: string;
  minDate: string;
}
const SERVER_DEFAULTS: Defaults = { date: "", time: "", minDate: "" };
let clientDefaults: Defaults | null = null;

function getClientDefaults(): Defaults {
  if (!clientDefaults) {
    const now = new Date();
    // Round up to the next :00 / :30 slot (rolls into tomorrow after 23:30).
    const slot = new Date(now);
    slot.setSeconds(0, 0);
    slot.setMinutes(now.getMinutes() < 30 ? 30 : 60);
    clientDefaults = {
      date: toDateInput(slot),
      time: `${pad(slot.getHours())}:${pad(slot.getMinutes())}`,
      minDate: toDateInput(now),
    };
  }
  return clientDefaults;
}
const getServerDefaults = () => SERVER_DEFAULTS;
const noopSubscribe = () => () => {};

const fieldShell =
  "group flex min-w-0 items-center gap-3 rounded-2xl border border-lp-line bg-lp-surface/70 px-4 py-2.5 transition-colors focus-within:border-lp-ink/40 focus-within:bg-white hover:bg-white";
const fieldLabel = "block text-[11px] font-semibold uppercase tracking-wider text-lp-muted";
const fieldInput =
  "w-full min-w-0 bg-transparent text-sm font-semibold text-lp-ink placeholder:font-medium placeholder:text-lp-muted/80 focus:outline-none";

export function BookingWidget({ className }: { className?: string }) {
  const router = useRouter();
  const [where, setWhere] = useState("");
  const [pickedDate, setDate] = useState("");
  const [pickedTime, setTime] = useState("");
  const [hours, setHours] = useState<number>(3);
  const [guests, setGuests] = useState(2);
  const [mode, setMode] = useState<"hourly" | "overnight">("hourly");

  // Defaults (today + next half-hour slot) come from the browser clock, so they
  // are read client-side only; the server renders the empty placeholders.
  const defaults = useSyncExternalStore(noopSubscribe, getClientDefaults, getServerDefaults);
  const date = pickedDate || defaults.date;
  const time = pickedTime || defaults.time;
  const minDate = defaults.minDate;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (where.trim()) params.set("q", where.trim());
    if (date) params.set("date", date);
    if (time) params.set("time", time);
    params.set("duration", String(hours));
    params.set("guests", String(guests));
    router.push(`/search?${params.toString()}`);
  };

  return (
    <form
      id="search"
      role="search"
      aria-label="Find a micro-stay"
      onSubmit={onSubmit}
      className={cn(
        "rounded-2xl border border-lp-line bg-white p-4 shadow-[0_20px_40px_-12px_rgba(0,20,40,0.18)] sm:rounded-[20px] sm:p-6",
        className,
      )}
    >
      <div className="mb-4 flex flex-col gap-3 border-b border-lp-line pb-4 md:flex-row md:items-center md:justify-between">
        <div role="tablist" aria-label="Booking type" className="inline-flex w-fit rounded-lg border border-lp-line bg-lp-surface p-1">
          {(["hourly", "overnight"] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={mode === item}
              onClick={() => {
                setMode(item);
                setHours(item === "overnight" ? 24 : 3);
              }}
              className={cn(
                "rounded-md px-3 py-2 text-sm font-semibold capitalize transition-colors",
                mode === item ? "bg-lp-ink text-white" : "text-lp-body hover:text-lp-ink",
              )}
            >
              {item === "hourly" ? "Hourly Booking" : "Overnight Stay"}
            </button>
          ))}
        </div>
        {mode === "hourly" && (
          <div className="flex flex-wrap items-center gap-2" aria-label="Select booking duration">
            <span className="mr-1 text-xs font-medium text-lp-muted">Duration</span>
            {DURATIONS.map((d) => (
              <button
                key={d.hours}
                type="button"
                aria-pressed={hours === d.hours}
                onClick={() => setHours(d.hours)}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                  hours === d.hours ? "border-[#006A61] bg-[#006A61] text-white" : "border-lp-line bg-white text-lp-body hover:border-[#006A61]",
                )}
              >
                {d.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid gap-2 md:grid-cols-[1.5fr_1fr_1fr]">
        <label className={fieldShell}>
          <MapPin className="h-5 w-5 shrink-0 text-lp-ink" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className={fieldLabel}>Where</span>
            <input
              type="text"
              value={where}
              onChange={(e) => setWhere(e.target.value)}
              placeholder="City, area or hotel"
              autoComplete="off"
              className={fieldInput}
            />
          </span>
        </label>

        <label className={fieldShell}>
          <CalendarDays className="h-5 w-5 shrink-0 text-lp-ink" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className={fieldLabel}>Check-in date</span>
            <input
              type="date"
              value={date}
              min={minDate || undefined}
              onChange={(e) => setDate(e.target.value)}
              className={cn(fieldInput, "cursor-pointer")}
            />
          </span>
        </label>

        <label className={fieldShell}>
          <Clock3 className="h-5 w-5 shrink-0 text-lp-ink" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className={fieldLabel}>Check-in time</span>
            <select value={time} onChange={(e) => setTime(e.target.value)} className={cn(fieldInput, "cursor-pointer appearance-none")}>
              {!time && <option value="">Choose arrival</option>}
              {TIME_SLOTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </span>
        </label>
      </div>

      <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto] 2xl:grid-cols-[1fr_auto_auto]">
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-lp-line bg-lp-surface/70 px-4 py-2.5 md:justify-start">
          <Users className="h-5 w-5 shrink-0 text-lp-ink" aria-hidden />
          <div>
            <span className={fieldLabel} id="guests-label">
              Guests
            </span>
            <div className="mt-0.5 flex items-center gap-2" role="group" aria-labelledby="guests-label">
              <button
                type="button"
                onClick={() => setGuests((g) => Math.max(1, g - 1))}
                disabled={guests <= 1}
                aria-label="Fewer guests"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-lp-line bg-white text-lp-ink transition-colors hover:border-lp-ink/40 disabled:opacity-40"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <output aria-live="polite" className="w-[4.5rem] whitespace-nowrap text-center text-sm font-semibold text-lp-ink">
                {guests} {guests === 1 ? "Guest" : "Guests"}
              </output>
              <button
                type="button"
                onClick={() => setGuests((g) => Math.min(6, g + 1))}
                disabled={guests >= 6}
                aria-label="More guests"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-lp-line bg-white text-lp-ink transition-colors hover:border-lp-ink/40 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        <button
          type="submit"
          className="flex items-center justify-center gap-2 rounded-2xl bg-lp-lime px-7 py-4 text-sm font-bold text-white shadow-[0_10px_24px_-10px_rgba(0,106,97,0.55)] transition-all hover:-translate-y-0.5 hover:bg-lp-lime-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lp-ink"
        >
          <Search className="h-4 w-4" aria-hidden />
          Find My Stay
        </button>
      </div>
    </form>
  );
}

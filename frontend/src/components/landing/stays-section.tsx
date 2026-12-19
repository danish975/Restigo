"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  Heart, MapPin, Star, Wifi, Snowflake, Car, Coffee, Tv, ShowerHead, ArrowUpRight, type LucideIcon,
} from "lucide-react";
import { SAMPLE_STAYS, STAY_FILTERS, type Amenity, type SampleStay, type StayFilter } from "./data";
import { cn, formatPaise } from "@/lib/utils";

const AMENITY_ICONS: Record<Amenity, { icon: LucideIcon; label: string }> = {
  wifi: { icon: Wifi, label: "Free Wi-Fi" },
  ac: { icon: Snowflake, label: "Air conditioning" },
  parking: { icon: Car, label: "Parking" },
  breakfast: { icon: Coffee, label: "Breakfast" },
  tv: { icon: Tv, label: "Smart TV" },
  shower: { icon: ShowerHead, label: "Rain shower" },
};

/* Favourites: a tiny localStorage-backed store (per-browser convenience only). */
const FAV_KEY = "restigo:favourite-stays";
const NO_FAVS: string[] = [];
let favCache: string[] | null = null;
const favListeners = new Set<() => void>();

function readFavs(): string[] {
  if (favCache === null) {
    try {
      const parsed = JSON.parse(localStorage.getItem(FAV_KEY) ?? "[]");
      favCache = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      favCache = []; // storage blocked or corrupt: keep favourites in memory only
    }
  }
  return favCache;
}

function subscribeFavs(cb: () => void) {
  favListeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === FAV_KEY) {
      favCache = null;
      cb();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    favListeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

function toggleFav(id: string) {
  const prev = readFavs();
  favCache = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(favCache));
  } catch {
    /* ignore */
  }
  favListeners.forEach((l) => l());
}

function useFavourites() {
  const favs = useSyncExternalStore(subscribeFavs, readFavs, () => NO_FAVS);
  return { favs, toggle: toggleFav };
}

export function StarRating({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn("flex items-center gap-0.5", className)} aria-label={`Rated ${value} out of 5`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star
          key={i}
          aria-hidden
          className={cn("h-3.5 w-3.5", i < Math.round(value) ? "fill-amber-400 text-amber-400" : "fill-lp-line text-lp-line")}
        />
      ))}
    </span>
  );
}

function StayCard({ stay, favourite, onToggle }: { stay: SampleStay; favourite: boolean; onToggle: () => void }) {
  const from = Math.min(...stay.packages.map((p) => p.pricePaise));
  const limited = stay.availability.tone === "limited";
  return (
    <article className="group flex h-full flex-col overflow-hidden rounded-[26px] border border-lp-line bg-white transition-all duration-300 hover:-translate-y-1 hover:shadow-[0_24px_48px_-24px_rgba(15,27,45,0.35)]">
      <div className="relative aspect-[4/3] overflow-hidden">
        <Image
          src={stay.image}
          alt={stay.imageAlt}
          fill
          sizes="(min-width: 1280px) 30vw, (min-width: 640px) 50vw, 100vw"
          className="object-cover transition-transform duration-700 group-hover:scale-105"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-black/0 to-black/10" />
        <span
          className={cn(
            "absolute left-3 top-3 flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold backdrop-blur-md",
            limited ? "bg-amber-50/95 text-amber-800" : "bg-white/95 text-emerald-700",
          )}
        >
          <span className={cn("h-1.5 w-1.5 rounded-full", limited ? "bg-amber-500" : "bg-emerald-500")} aria-hidden />
          {stay.availability.label}
        </span>
        <button
          type="button"
          onClick={onToggle}
          aria-pressed={favourite}
          aria-label={favourite ? `Remove ${stay.name} from favourites` : `Save ${stay.name} to favourites`}
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-lp-ink shadow-sm transition-transform hover:scale-110 active:scale-95"
        >
          <Heart className={cn("h-4 w-4 transition-colors", favourite ? "fill-rose-500 text-rose-500" : "")} />
        </button>
        <div className="absolute inset-x-3 bottom-3 flex items-end justify-between text-white">
          <div>
            <h3 className="font-display text-lg font-bold leading-tight">{stay.name}</h3>
            <p className="mt-0.5 flex items-center gap-1 text-sm text-white/85">
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              {stay.area}, {stay.city}
            </p>
          </div>
          <span className="flex items-center gap-1 rounded-full bg-black/35 px-2 py-1 text-xs font-semibold backdrop-blur-md">
            <Star className="h-3 w-3 fill-amber-400 text-amber-400" aria-hidden />
            {stay.rating.toFixed(1)}
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4 sm:p-5">
        <div className="flex items-center justify-between text-xs text-lp-muted">
          <StarRating value={stay.rating} />
          <span>{stay.reviews} reviews</span>
        </div>

        <ul className="mt-3 space-y-1.5" aria-label="Stay packages">
          {stay.packages.map((p) => (
            <li key={p.label} className="flex items-center justify-between rounded-xl bg-lp-surface px-3 py-2 text-sm">
              <span className="font-medium text-lp-body">{p.label}</span>
              <span className="font-semibold text-lp-ink">{formatPaise(p.pricePaise)}</span>
            </li>
          ))}
        </ul>

        <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Amenities">
          {stay.amenities.map((a) => {
            const { icon: Icon, label } = AMENITY_ICONS[a];
            return (
              <li
                key={a}
                title={label}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-lp-line text-lp-body"
              >
                <Icon className="h-3.5 w-3.5" aria-hidden />
                <span className="sr-only">{label}</span>
              </li>
            );
          })}
        </ul>

        <div className="mt-auto flex items-end justify-between gap-3 pt-4">
          <p className="text-xs text-lp-muted">
            Starting from
            <span className="block font-display text-xl font-extrabold text-lp-ink">{formatPaise(from)}</span>
          </p>
          <Link
            href={`/search?q=${encodeURIComponent(stay.city)}`}
            className="flex items-center gap-1.5 rounded-full bg-lp-ink px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-lp-ink/85"
          >
            View Details
            <ArrowUpRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>
      </div>
    </article>
  );
}

export function StaysSection() {
  const [filter, setFilter] = useState<StayFilter>("all");
  const { favs, toggle } = useFavourites();

  const stays = useMemo(
    () => (filter === "all" ? SAMPLE_STAYS : SAMPLE_STAYS.filter((s) => s.tags.includes(filter))),
    [filter],
  );

  return (
    <section id="featured-stays" aria-labelledby="stays-heading" className="border-y border-lp-line bg-lp-surface py-14 sm:py-20">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
      <div className="text-center">
        <h2 id="stays-heading" className="font-display text-3xl font-extrabold tracking-tight text-lp-ink sm:text-4xl">
          Find Your Perfect Stay
        </h2>
        <p className="mx-auto mt-3 max-w-md text-[15px] text-lp-muted">
          Premium comfort, flexible hours, and stays that fit your schedule.
        </p>
      </div>

      <div className="mt-8 flex items-center justify-between gap-4">
        <div
          role="toolbar"
          aria-label="Filter stays"
          className="-mx-4 flex min-w-0 gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0"
        >
          {STAY_FILTERS.map((f) => {
            const active = f.id === filter;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f.id)}
                className={cn(
                  "shrink-0 rounded-full border px-4 py-2 text-sm font-semibold transition-all",
                  active
                    ? "border-lp-lime bg-lp-lime text-white shadow-[0_6px_16px_-8px_rgba(0,106,97,0.5)]"
                    : "border-lp-line bg-white text-lp-body hover:border-lp-ink/25 hover:text-lp-ink",
                )}
              >
                {f.label}
              </button>
            );
          })}
        </div>
        <Link href="/search" className="hidden shrink-0 text-sm font-semibold text-lp-ink underline-offset-4 hover:underline md:block">
          See all
        </Link>
      </div>

      <p className="sr-only" aria-live="polite">
        {stays.length} {stays.length === 1 ? "stay" : "stays"} shown
      </p>

      <motion.div layout className="mt-6 grid gap-5 sm:grid-cols-2">
        <AnimatePresence mode="popLayout" initial={false}>
          {stays.map((stay) => (
            <motion.div
              key={stay.id}
              layout
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.25 }}
            >
              <StayCard stay={stay} favourite={favs.includes(stay.id)} onToggle={() => toggle(stay.id)} />
            </motion.div>
          ))}
        </AnimatePresence>
      </motion.div>

      {stays.length === 0 && (
        <p className="mt-6 rounded-2xl bg-lp-surface p-8 text-center text-sm text-lp-muted">
          No stays match this filter yet. Try another category.
        </p>
      )}

      <Link
        href="/search"
        className="mt-6 block rounded-full border border-lp-line py-3 text-center text-sm font-semibold text-lp-ink md:hidden"
      >
        See all stays
      </Link>
      </div>
    </section>
  );
}

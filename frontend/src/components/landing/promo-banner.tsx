"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { MapPin, Star, Check } from "lucide-react";
import { SAMPLE_STAYS } from "./data";
import { cn, formatPaise } from "@/lib/utils";

export function PromoBanner() {
  const [index, setIndex] = useState(0);
  const stay = SAMPLE_STAYS[index];
  const from = Math.min(...stay.packages.map((p) => p.pricePaise));
  const first = stay.packages[0];

  return (
    <section
      aria-labelledby="promo-heading"
      className="relative isolate flex min-h-[560px] flex-col justify-between overflow-hidden rounded-[28px] p-6 text-white sm:p-8"
    >
      <Image
        src="/landing/lounge.webp"
        alt="Hotel lounge with leather armchairs and a softly lit marble bar"
        fill
        sizes="(min-width: 1280px) 38vw, 100vw"
        className="-z-10 object-cover"
      />
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-[#0b1424]/85 via-[#0b1424]/35 to-[#0b1424]/70" />

      <div className="max-w-sm">
        <h2 id="promo-heading" className="font-display text-[28px] font-extrabold leading-[1.15] tracking-tight sm:text-[32px]">
          Make Every Short Stay Feel Special
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-white/80">
          Discover handpicked hotels designed around your time and comfort.
        </p>
      </div>

      <div className="mt-8 space-y-4">
        <div className="flex gap-2" role="tablist" aria-label="Featured hotels">
          {SAMPLE_STAYS.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={i === index}
              aria-label={s.name}
              onClick={() => setIndex(i)}
              className={cn(
                "relative h-12 w-12 overflow-hidden rounded-full border-2 transition-all sm:h-14 sm:w-14",
                i === index ? "scale-105 border-lp-lime" : "border-white/60 opacity-80 hover:opacity-100",
              )}
            >
              <Image src={s.image} alt="" fill sizes="56px" className="object-cover" />
              {i === index && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                  <Check className="h-4 w-4 text-lp-lime" aria-hidden />
                </span>
              )}
            </button>
          ))}
        </div>

        <article
          role="tabpanel"
          aria-live="polite"
          className="flex gap-3 rounded-[22px] bg-white p-3 text-lp-ink shadow-[0_24px_48px_-20px_rgba(0,0,0,0.6)] sm:gap-4"
        >
          <div className="relative w-24 shrink-0 overflow-hidden rounded-2xl sm:w-28">
            <Image src={stay.image} alt={stay.imageAlt} fill sizes="112px" className="object-cover" />
          </div>
          <div className="min-w-0 flex-1 py-0.5">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-[15px] font-bold leading-snug">{stay.name}</h3>
              <span className="flex shrink-0 items-center gap-1 text-xs font-semibold">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden />
                {stay.rating.toFixed(1)}
              </span>
            </div>
            <p className="mt-0.5 flex items-center gap-1 text-xs text-lp-muted">
              <MapPin className="h-3 w-3" aria-hidden />
              {stay.area}, {stay.city}
            </p>
            <p className="mt-2 flex flex-wrap gap-1">
              {stay.packages.map((p) => (
                <span key={p.label} className="rounded-full bg-lp-surface px-2 py-0.5 text-[11px] font-medium text-lp-body">
                  {p.label}
                </span>
              ))}
            </p>
            <div className="mt-2.5 flex items-center justify-between gap-2">
              <p className="font-display text-lg font-extrabold">
                {formatPaise(from)}
                <span className="ml-1 text-xs font-medium text-lp-muted">onwards</span>
              </p>
              <Link
                href={`/search?q=${encodeURIComponent(stay.city)}&duration=${first.hours}`}
                className="shrink-0 whitespace-nowrap rounded-full bg-lp-lime px-4 py-2 text-xs font-bold text-lp-ink transition-colors hover:bg-lp-lime-hover"
              >
                Book Now
              </Link>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}

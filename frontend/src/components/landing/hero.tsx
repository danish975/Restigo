import Image from "next/image";
import { Sparkles } from "lucide-react";
import { BookingWidget } from "./booking-widget";

export function Hero() {
  return (
    <section
      id="top"
      aria-labelledby="hero-heading"
      className="relative isolate overflow-hidden px-4 pb-8 pt-14 sm:px-8 sm:pb-12 sm:pt-20 lg:px-12 lg:pt-24"
    >
      <Image
        src="/landing/hero-suite.webp"
        alt="Luxury hotel suite at night with floor-to-ceiling windows overlooking a city skyline"
        fill
        loading="eager"
        fetchPriority="high"
        sizes="100vw"
        className="-z-10 object-cover"
      />
      <div className="absolute inset-0 -z-10 bg-[#001428]/75" />

      <div className="mx-auto max-w-[1280px] text-white">
        <div className="max-w-3xl">
          <p className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-1.5 text-xs font-semibold text-white backdrop-blur-md sm:text-sm">
            <Sparkles className="h-4 w-4" aria-hidden />
            Flexible Stays. Better Experiences.
          </p>
          <h1
            id="hero-heading"
            className="mt-5 font-display text-[38px] font-bold leading-[1.1] tracking-tight sm:text-[52px] 2xl:text-[60px]"
          >
            Stay Your Way. Pay Only for Your Time.
          </h1>
          <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-white/85 sm:text-base">
            Discover hotels, private spaces, and workspaces. Book by the hour or stay overnight with complete flexibility.
          </p>
        </div>
      </div>

      <div className="mx-auto max-w-[1280px]">
        <BookingWidget className="relative mt-9 sm:mt-12" />
      </div>
    </section>
  );
}

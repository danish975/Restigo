import Image from "next/image";
import { CalendarClock, ShieldCheck, Zap, LockKeyhole, Star, BadgeCheck, type LucideIcon } from "lucide-react";

const BENEFITS: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: CalendarClock, title: "Flexible Booking", body: "Book rooms for a few hours or a full day." },
  { icon: ShieldCheck, title: "Verified Hotels", body: "Discover trusted and quality-checked properties." },
  { icon: Zap, title: "Instant Confirmation", body: "Book your preferred stay without unnecessary delays." },
  { icon: LockKeyhole, title: "Secure Payments", body: "Enjoy secure and hassle-free transactions." },
];

export function WhySection() {
  return (
    <section id="about" aria-labelledby="why-heading" className="bg-[#E7F2FF] py-14 sm:py-20">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
      <div className="text-center">
        <h2 id="why-heading" className="font-display text-2xl font-extrabold tracking-tight text-lp-ink sm:text-[28px]">
          What Makes Restigo Special
        </h2>
        <p className="mx-auto mt-2 max-w-xs text-sm text-lp-muted">
          Everything you need for a comfortable and flexible stay.
        </p>
      </div>

      <div className="mt-8 grid items-center gap-8 sm:grid-cols-2 sm:gap-5">
        <ul className="space-y-5">
          {BENEFITS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-lp-ink shadow-sm">
                <Icon className="h-[18px] w-[18px]" aria-hidden />
              </span>
              <div>
                <h3 className="font-display text-[15px] font-bold text-lp-ink">{title}</h3>
                <p className="mt-0.5 text-[13px] leading-relaxed text-lp-muted">{body}</p>
              </div>
            </li>
          ))}
        </ul>

        {/* Overlapping image collage */}
        <div className="relative mx-auto h-[330px] w-full max-w-[300px] sm:max-w-none" aria-hidden>
          <div className="absolute right-0 top-6 h-[290px] w-[74%] overflow-hidden rounded-[22px] shadow-[0_20px_40px_-20px_rgba(15,27,45,0.5)]">
            <Image src="/landing/city-room.webp" alt="" fill sizes="240px" className="object-cover" />
          </div>
          <div className="absolute left-0 top-[34%] h-[120px] w-[60%] overflow-hidden rounded-[18px] border-4 border-white shadow-[0_16px_32px_-14px_rgba(15,27,45,0.55)]">
            <Image src="/landing/skyline-lounge.webp" alt="" fill sizes="200px" className="object-cover" />
          </div>
          <div className="absolute right-3 top-0 flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-lp-ink shadow-md">
            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
            4.8 Avg Rating
          </div>
          <div className="absolute bottom-1 left-2 flex items-center gap-2 rounded-2xl bg-white px-3 py-2 shadow-lg">
            <span className="flex -space-x-2">
              {["bg-[#ffd8b5]", "bg-[#cfe3ff]", "bg-[#dff5c4]"].map((c) => (
                <span key={c} className={`h-6 w-6 rounded-full border-2 border-white ${c}`} />
              ))}
            </span>
            <span className="text-[11px] font-semibold leading-tight text-lp-ink">
              Booked in
              <span className="block text-lp-muted">under 2 minutes</span>
            </span>
          </div>
          <div className="absolute bottom-16 right-[-6px] flex items-center gap-1 rounded-full bg-lp-lime px-2.5 py-1 text-[11px] font-bold text-lp-ink shadow-md">
            <BadgeCheck className="h-3.5 w-3.5" />
            Verified
          </div>
        </div>
      </div>
      </div>
    </section>
  );
}

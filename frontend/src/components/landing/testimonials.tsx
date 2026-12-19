import { Quote, CalendarCheck } from "lucide-react";
import { TESTIMONIALS } from "./data";
import { StarRating } from "./stays-section";

export function Testimonials() {
  return (
    <section aria-labelledby="reviews-heading" className="border-y border-lp-line bg-lp-surface py-14 sm:py-20">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
      <div className="text-center">
        <h2 id="reviews-heading" className="font-display text-2xl font-extrabold tracking-tight text-lp-ink sm:text-[28px]">
          What Our Guests Say
        </h2>
        <p className="mx-auto mt-2 max-w-xs text-sm text-lp-ink/70">
          Real stays, real schedules: see why guests choose Restigo.
        </p>
      </div>

      <ul className="mt-8 grid gap-5 lg:grid-cols-3">
        {TESTIMONIALS.map((t) => (
          <li key={t.name}>
            <figure className="rounded-[22px] bg-white p-5 shadow-[0_14px_30px_-18px_rgba(15,27,45,0.45)]">
              <div className="flex items-center justify-between">
                <StarRating value={t.rating} />
                <Quote className="h-5 w-5 text-lp-lime-hover" aria-hidden />
              </div>
              <blockquote className="mt-3 text-[14px] leading-relaxed text-lp-body">“{t.quote}”</blockquote>
              <figcaption className="mt-4 flex items-center justify-between gap-3">
                <span className="flex items-center gap-3">
                  <span
                    aria-hidden
                    className={`flex h-10 w-10 items-center justify-center rounded-full font-display text-sm font-bold ${t.avatarClass}`}
                  >
                    {t.initials}
                  </span>
                  <span>
                    <span className="block text-sm font-bold text-lp-ink">{t.name}</span>
                    <span className="block text-xs text-lp-muted">{t.role}</span>
                  </span>
                </span>
                <span className="hidden items-center gap-1 rounded-full bg-lp-surface px-2.5 py-1 text-[11px] font-medium text-lp-body sm:flex">
                  <CalendarCheck className="h-3 w-3" aria-hidden />
                  {t.booking}
                </span>
              </figcaption>
              <p className="mt-3 flex items-center gap-1 text-[11px] font-medium text-lp-muted sm:hidden">
                <CalendarCheck className="h-3 w-3" aria-hidden />
                {t.booking}
              </p>
            </figure>
          </li>
        ))}
      </ul>
      </div>
    </section>
  );
}

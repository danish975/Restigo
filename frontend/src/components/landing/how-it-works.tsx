import { Compass, Clock3, BedDouble, ArrowRight, type LucideIcon } from "lucide-react";

const STEPS: { n: string; icon: LucideIcon; title: string; body: string }[] = [
  { n: "01", icon: Compass, title: "Discover", body: "Explore hotels and available micro-stay packages near you." },
  { n: "02", icon: Clock3, title: "Choose Your Time", body: "Select your preferred date, arrival time, and duration." },
  { n: "03", icon: BedDouble, title: "Book & Relax", body: "Confirm your booking in seconds and enjoy your stay." },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" aria-labelledby="how-heading" className="py-16 sm:py-24">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
      <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-end">
        <div>
          <p className="text-sm font-semibold uppercase tracking-[0.18em] text-lp-muted">How Restigo works</p>
          <h2 id="how-heading" className="mt-2 max-w-lg font-display text-3xl font-extrabold tracking-tight text-lp-ink sm:text-4xl">
            Three steps to a stay that fits your day
          </h2>
        </div>
        <a
          href="#search"
          className="inline-flex items-center gap-2 rounded-full bg-lp-ink px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-lp-ink/85"
        >
          Start booking
          <ArrowRight className="h-4 w-4" aria-hidden />
        </a>
      </div>

      <ol className="relative mt-10 grid gap-5 md:grid-cols-3">
        {/* connector line (desktop) */}
        <span aria-hidden className="absolute left-[16%] right-[16%] top-[52px] hidden border-t-2 border-dashed border-lp-line md:block" />
        {STEPS.map(({ n, icon: Icon, title, body }, i) => (
          <li
            key={n}
            className="relative rounded-[26px] border border-lp-line bg-white p-7 transition-shadow hover:shadow-[0_20px_40px_-24px_rgba(15,27,45,0.35)]"
          >
            <div className="flex items-center justify-between">
              <span
                className={`flex h-14 w-14 items-center justify-center rounded-2xl ${i === 1 ? "bg-lp-lime" : "bg-lp-sky"} text-lp-ink`}
              >
                <Icon className="h-6 w-6" aria-hidden />
              </span>
              <span className="font-display text-4xl font-extrabold text-lp-line" aria-hidden>
                {n}
              </span>
            </div>
            <h3 className="mt-6 font-display text-xl font-bold text-lp-ink">
              <span className="sr-only">Step {n}: </span>
              {title}
            </h3>
            <p className="mt-2 text-[15px] leading-relaxed text-lp-muted">{body}</p>
          </li>
        ))}
      </ol>
      </div>
    </section>
  );
}

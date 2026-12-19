import Link from "next/link";
import { Clock } from "lucide-react";

const COLUMNS: { title: string; links: { label: string; href: string }[] }[] = [
  {
    title: "Explore Stays",
    links: [
      { label: "Hourly stays", href: "/search?duration=3" },
      { label: "Half-day stays", href: "/search?duration=6" },
      { label: "Full-day stays", href: "/search?duration=24" },
      { label: "Luxury hotels", href: "/search?type=hotel" },
    ],
  },
  {
    title: "About Restigo",
    links: [
      { label: "Our story", href: "#about" },
      { label: "How it works", href: "#how-it-works" },
      { label: "List your property", href: "/register" },
      { label: "Careers", href: "#" },
    ],
  },
  {
    title: "Help & Support",
    links: [
      { label: "Help centre", href: "#" },
      { label: "Cancellations & refunds", href: "#" },
      { label: "Contact us", href: "#" },
      { label: "Safety", href: "#" },
    ],
  },
];

/* Minimal monochrome social marks (lucide no longer ships brand icons). */
const SOCIALS = [
  {
    label: "Instagram",
    svg: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.5" cy="6.5" r="0.8" fill="currentColor" />
      </>
    ),
  },
  {
    label: "X",
    svg: (
      <>
        <path d="M4 4l16 16" />
        <path d="M20 4L4 20" />
      </>
    ),
  },
  {
    label: "LinkedIn",
    svg: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <path d="M8 10v7M8 7v.01M12 17v-4a2 2 0 0 1 4 0v4M12 10v7" />
      </>
    ),
  },
  {
    label: "YouTube",
    svg: (
      <>
        <rect x="2.5" y="5.5" width="19" height="13" rx="4" />
        <path d="M10.5 9.5v5l4-2.5z" fill="currentColor" />
      </>
    ),
  },
];

export function LandingFooter() {
  return (
    <footer className="bg-lp-ink text-white">
      <div className="mx-auto max-w-[1280px] px-4 pb-8 pt-14 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div className="max-w-sm">
            <Link href="/" className="flex items-center gap-2.5" aria-label="Restigo home">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0D9488]">
                <Clock className="h-5 w-5 text-white" aria-hidden />
              </span>
              <span className="font-display text-xl font-extrabold tracking-tight">
                RESTIGO
              </span>
            </Link>
            <p className="mt-4 text-sm leading-relaxed text-white/65">
              Flexible hotel stays by the hour, half-day or full day. Rest, refresh or work in comfort, and pay only
              for the time you need.
            </p>
            <ul className="mt-6 flex gap-2" aria-label="Social media">
              {SOCIALS.map((s) => (
                <li key={s.label}>
                  <a
                    href="#"
                    aria-label={s.label}
                    className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 text-white/80 transition-colors hover:border-lp-lime hover:bg-lp-lime hover:text-lp-ink"
                  >
                    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      {s.svg}
                    </svg>
                  </a>
                </li>
              ))}
            </ul>
          </div>

          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:col-span-3">
            {COLUMNS.map((col) => (
              <nav key={col.title} aria-label={col.title}>
                <h3 className="font-display text-sm font-bold">{col.title}</h3>
                <ul className="mt-4 space-y-2.5">
                  {col.links.map((l) => (
                    <li key={l.label}>
                      <Link href={l.href} className="text-sm text-white/65 transition-colors hover:text-lp-lime">
                        {l.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>
        </div>

        <div className="mt-12 flex flex-col gap-4 border-t border-white/10 pt-6 text-xs text-white/50 sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} Restigo. All rights reserved.</p>
          <ul className="flex gap-5">
            <li><Link href="#" className="hover:text-white">Terms of Service</Link></li>
            <li><Link href="#" className="hover:text-white">Privacy Policy</Link></li>
            <li><Link href="#" className="hover:text-white">Cookie Policy</Link></li>
          </ul>
        </div>
      </div>
    </footer>
  );
}

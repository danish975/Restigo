"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { Menu, X, LayoutDashboard } from "lucide-react";
import { useAuthStore } from "@/stores/auth-store";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "#destinations", label: "Explore Stays" },
  { href: "#featured-stays", label: "Hourly Hotels" },
  { href: "#featured-stays", label: "Overnight Stays" },
  { href: "#how-it-works", label: "How It Works" },
  { href: "#list-property", label: "For Hosts" },
];

/** Official Restigo logo (mark + wordmark + "Stay Smart. Stay Flexible." tagline). */
export function RestigoLogo({ className }: { className?: string }) {
  return (
    <Image
      src="/brand/restigo-logo.webp"
      alt="Restigo – Stay Smart. Stay Flexible."
      width={825}
      height={192}
      loading="eager"
      className={cn("h-9 w-auto sm:h-11", className)}
    />
  );
}

export function LandingHeader() {
  const { user, isAuthenticated } = useAuthStore();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const dashboardHref =
    user?.role === "provider" ? "/dashboard/provider" : user?.role === "admin" ? "/dashboard/admin" : "/dashboard/bookings";

  return (
    <header
      className={cn(
        "sticky top-0 z-50 bg-white/85 backdrop-blur-xl transition-shadow duration-300",
        scrolled ? "shadow-[0_6px_24px_-12px_rgba(15,27,45,0.18)]" : "",
      )}
    >
      <nav aria-label="Main" className="mx-auto flex h-20 max-w-[1280px] items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link href="/" aria-label="Restigo home" className="shrink-0">
          <RestigoLogo />
        </Link>

        <ul className="hidden items-center gap-1 lg:flex">
          {NAV.map((item) => (
            <li key={item.label}>
              <a
                href={item.href}
                className="rounded-full px-4 py-2 text-sm font-medium text-lp-body transition-colors hover:bg-lp-surface hover:text-lp-ink"
              >
                {item.label}
              </a>
            </li>
          ))}
        </ul>

        <div className="flex items-center gap-2">
          {isAuthenticated ? (
            <Link
              href={dashboardHref}
              className="hidden items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold text-lp-ink transition-colors hover:bg-lp-surface sm:flex"
            >
              <LayoutDashboard className="h-4 w-4" aria-hidden />
              Dashboard
            </Link>
          ) : (
            <Link
              href="/login"
              className="hidden rounded-full border border-lp-line px-5 py-2.5 text-sm font-semibold text-lp-ink transition-colors hover:border-lp-ink/30 hover:bg-lp-surface sm:block"
            >
              Login
            </Link>
          )}
          <a
            href="/register"
            className="hidden rounded-full bg-lp-lime px-5 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_-10px_rgba(0,106,97,0.55)] transition-all hover:-translate-y-0.5 hover:bg-lp-lime-hover sm:block"
          >
            Sign Up
          </a>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="rounded-full p-2.5 text-lp-ink transition-colors hover:bg-lp-surface lg:hidden"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="landing-mobile-menu"
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </nav>

      {open && (
        <div id="landing-mobile-menu" className="border-t border-lp-line bg-white px-4 pb-5 pt-2 lg:hidden">
          <ul className="space-y-1">
            {NAV.map((item) => (
              <li key={item.label}>
                <a
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className="block rounded-2xl px-4 py-3 text-base font-medium text-lp-ink hover:bg-lp-surface"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Link
              href={isAuthenticated ? dashboardHref : "/login"}
              onClick={() => setOpen(false)}
              className="rounded-full border border-lp-line px-4 py-3 text-center text-sm font-semibold text-lp-ink"
            >
              {isAuthenticated ? "Dashboard" : "Login"}
            </Link>
            <a
              href="#search"
              onClick={() => setOpen(false)}
              className="rounded-full bg-lp-lime px-4 py-3 text-center text-sm font-bold text-white"
            >
              Book a Stay
            </a>
          </div>
        </div>
      )}
    </header>
  );
}

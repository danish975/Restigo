import Image from "next/image";
import Link from "next/link";
import { ArrowRight, BadgeCheck, Building2, CreditCard, MapPin, WalletCards } from "lucide-react";

const DESTINATIONS = [
  { city: "Delhi", label: "A lively capital, made easy", image: "/landing/skyline-lounge.webp" },
  { city: "Chandigarh", label: "A calmer kind of city break", image: "/landing/boutique-room.webp" },
  { city: "Mumbai", label: "Stay close to what moves you", image: "/landing/city-room.webp" },
  { city: "Bangalore", label: "A comfortable pause between plans", image: "/landing/hero-suite.webp" },
  { city: "Goa", label: "A little more time by the coast", image: "/landing/lounge.webp" },
  { city: "Jaipur", label: "Make room for a change of pace", image: "/landing/rest-pod.webp" },
];

export function DestinationsSection() {
  return (
    <section id="destinations" aria-labelledby="destinations-heading" className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
      <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#006A61]">Find your next stop</p>
          <h2 id="destinations-heading" className="mt-2 font-display text-3xl font-bold tracking-tight text-lp-ink sm:text-4xl">Popular Destinations</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-lp-muted sm:text-base">Explore flexible stays in India’s most-loved travel and business hubs.</p>
        </div>
        <Link href="/search" className="inline-flex items-center gap-2 text-sm font-semibold text-[#006A61] hover:text-lp-ink">
          View all cities <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {DESTINATIONS.map((destination) => (
          <Link
            key={destination.city}
            href={`/search?q=${encodeURIComponent(destination.city)}`}
            className="group relative aspect-[4/3] overflow-hidden rounded-2xl border border-lp-line bg-lp-ink shadow-sm"
          >
            <Image src={destination.image} alt={`${destination.city} stay`} fill sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw" className="object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#001428]/85 via-[#001428]/15 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 p-5 text-white sm:p-6">
              <div>
                <h3 className="font-display text-2xl font-semibold">{destination.city}</h3>
                <p className="mt-1 text-sm text-white/80">{destination.label}</p>
              </div>
              <span className="mb-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-lp-ink transition-colors group-hover:bg-[#0D9488] group-hover:text-white">
                <MapPin className="h-4 w-4" aria-hidden />
              </span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function PaymentOptionsSection() {
  return (
    <section aria-labelledby="payment-heading" className="bg-white py-14 sm:py-20">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#006A61]">Simple and flexible</p>
          <h2 id="payment-heading" className="mt-2 font-display text-3xl font-bold tracking-tight text-lp-ink sm:text-4xl">Pay the way that works for you</h2>
          <p className="mt-3 text-sm leading-6 text-lp-muted sm:text-base">Choose a convenient checkout option for your plans.</p>
        </div>
        <div className="mx-auto mt-8 grid max-w-4xl gap-5 md:grid-cols-2">
          <article className="rounded-2xl border border-lp-line bg-lp-surface p-6 sm:p-8">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#E7F2FF] text-[#004B73]"><CreditCard className="h-6 w-6" aria-hidden /></span>
            <h3 className="mt-5 font-display text-xl font-semibold text-lp-ink">Pay Online</h3>
            <p className="mt-2 text-sm leading-6 text-lp-muted">Pay securely during booking and keep your confirmation ready for arrival.</p>
          </article>
          <article className="rounded-2xl border border-lp-line bg-lp-surface p-6 sm:p-8">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#E6F7F5] text-[#006A61]"><WalletCards className="h-6 w-6" aria-hidden /></span>
            <h3 className="mt-5 font-display text-xl font-semibold text-lp-ink">Pay at Hotel</h3>
            <p className="mt-2 text-sm leading-6 text-lp-muted">When offered by a property, reserve your stay and settle the bill at reception.</p>
          </article>
        </div>
      </div>
    </section>
  );
}

export function HostSection() {
  return (
    <section id="list-property" aria-labelledby="host-heading" className="mx-auto max-w-[1280px] px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
      <div className="grid overflow-hidden rounded-2xl bg-[#001428] text-white lg:grid-cols-2">
        <div className="flex flex-col items-start justify-center p-7 sm:p-10 lg:p-12">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold text-[#B3FFF3]"><Building2 className="h-4 w-4" aria-hidden /> For property owners</span>
          <h2 id="host-heading" className="mt-5 max-w-lg font-display text-3xl font-bold leading-tight sm:text-4xl">Make every room and every hour count.</h2>
          <p className="mt-4 max-w-xl text-sm leading-6 text-white/75 sm:text-base">Reach travelers looking for a flexible stay. Manage your rooms, availability, and bookings in one place.</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/register?role=provider" className="inline-flex items-center gap-2 rounded-lg bg-[#0D9488] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#006A61]">List Your Property <ArrowRight className="h-4 w-4" aria-hidden /></Link>
            <span className="inline-flex items-center gap-2 rounded-lg border border-white/20 px-4 py-3 text-sm text-white/85"><BadgeCheck className="h-4 w-4 text-[#6BD8CB]" aria-hidden /> Verified listings</span>
          </div>
        </div>
        <div className="relative min-h-64 lg:min-h-[380px]">
          <Image src="/landing/skyline-lounge.webp" alt="A welcoming hotel lounge ready for guests" fill sizes="(min-width: 1024px) 50vw, 100vw" className="object-cover" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#001428]/30 to-transparent" />
          <div className="absolute bottom-5 left-5 rounded-xl border border-white/20 bg-white/95 p-4 text-lp-ink shadow-lg sm:bottom-8 sm:left-8">
            <p className="text-xs font-semibold uppercase tracking-wide text-lp-muted">One flexible marketplace</p>
            <p className="mt-1 font-display text-lg font-semibold">Hourly stays · Overnight rooms</p>
          </div>
        </div>
      </div>
    </section>
  );
}

const FAQS = [
  { question: "What is Restigo?", answer: "Restigo helps you find hotels, private spaces, and workspaces for a few hours or an overnight stay." },
  { question: "Can I book a hotel for just a few hours?", answer: "Yes. Choose an available duration and arrival time that fits your schedule." },
  { question: "Can I choose my check-in time?", answer: "You can choose a preferred arrival time while searching. Available options depend on each property." },
  { question: "Can I pay at the hotel?", answer: "Some properties offer Pay at Hotel. Look for the payment options shown during booking." },
  { question: "How do I list my property?", answer: "Register as a property provider to submit your listing and manage your rooms on Restigo." },
];

export function FAQSection() {
  return (
    <section aria-labelledby="faq-heading" className="mx-auto max-w-4xl px-4 py-14 sm:px-6 sm:py-20">
      <div className="text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[#006A61]">A few helpful answers</p>
        <h2 id="faq-heading" className="mt-2 font-display text-3xl font-bold tracking-tight text-lp-ink sm:text-4xl">Frequently Asked Questions</h2>
      </div>
      <div className="mt-8 space-y-3">
        {FAQS.map((faq, index) => (
          <details key={faq.question} open={index === 0} className="group rounded-xl border border-lp-line bg-white p-5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-display text-base font-semibold text-lp-ink marker:hidden">
              {faq.question}<span aria-hidden className="text-xl leading-none text-[#006A61] transition-transform group-open:rotate-45">+</span>
            </summary>
            <p className="pt-3 text-sm leading-6 text-lp-muted">{faq.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

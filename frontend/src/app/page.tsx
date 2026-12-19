import type { Metadata } from "next";
import { LandingHeader } from "@/components/landing/landing-header";
import { Hero } from "@/components/landing/hero";
import { StaysSection } from "@/components/landing/stays-section";
import { WhySection } from "@/components/landing/why-section";
import { Testimonials } from "@/components/landing/testimonials";
import { HowItWorks } from "@/components/landing/how-it-works";
import { LandingFooter } from "@/components/landing/landing-footer";
import { DestinationsSection, FAQSection, HostSection, PaymentOptionsSection } from "@/components/landing/marketplace-sections";

export const metadata: Metadata = {
  title: "Restigo | Hourly Hotels, Overnight Stays & Workspaces",
  description:
    "Discover hotels, private spaces, and workspaces. Book by the hour or stay overnight with complete flexibility.",
};

export default function HomePage() {
  return (
    <div className="landing min-h-screen overflow-x-clip">
      <LandingHeader />
      <Hero />
      <main>
        <DestinationsSection />
        <StaysSection />
        <HowItWorks />
        <WhySection />
        <PaymentOptionsSection />
        <HostSection />
        <Testimonials />
        <FAQSection />
      </main>

      <LandingFooter />
    </div>
  );
}

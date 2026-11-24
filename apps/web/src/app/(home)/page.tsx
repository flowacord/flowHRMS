import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, CalendarDays, Check } from "lucide-react";
import { getAppSession, hasSupabaseUser } from "@/lib/auth/session";
import { CtaBand } from "@/components/marketing/CtaBand";
import { Evidence } from "@/components/marketing/Evidence";
import { FeatureCards } from "@/components/marketing/FeatureCards";
import { HeroShowcase } from "@/components/marketing/HeroShowcase";
import { OperatingLoop } from "@/components/marketing/OperatingLoop";
import { Pricing } from "@/components/marketing/Pricing";
import { loadMarketingPlans } from "@/lib/billing/store";
import { DEFAULT_TRIAL_DAYS } from "@/lib/platform/trial-length";
import { Reveal } from "@/components/marketing/Reveal";
import { TrustStrip } from "@/components/marketing/TrustStrip";
import { UseCases } from "@/components/marketing/UseCases";

export const metadata: Metadata = {
  title: "FlowHRMS by Flowacord",
  description:
    "A simple and powerful HRMS to manage your team, attendance, leaves, payroll and more — from one phone-first system built for Indian SMEs.",
};

/** "Book a demo" has no form of its own (/demo now leads to sign-up), so it writes to support. */
const DEMO_MAILTO = `mailto:help@flowacord.com?subject=${encodeURIComponent("FlowHRMS demo request")}&body=${encodeURIComponent(
  ["Hello Flowacord team,", "", "I would like a demo of FlowHRMS.", "", "Name:", "Company:", "Team size:", "Phone:", "A good time to call:"].join("\n"),
)}`;

/**
 * The landing page, served AT the root.
 *
 * It used to be a redirect to /product, then an import of that page. Both
 * were wrong for the same reason: the address people type, share and print
 * should be the one they end up on. It is now a page in its own right.
 *
 * Signed-in people are still routed to their own surface, because the root
 * is also where they arrive from a bookmark.
 */
export default async function LandingPage() {
  const session = await getAppSession();
  if (session) {
    if (session.permissions.has("admin.access")) redirect("/admin");
    redirect("/home");
  }
  // Authenticated with Supabase but no usable FlowHRMS account — sign-in says
  // why, rather than dropping them on marketing with no explanation.
  if (await hasSupabaseUser()) redirect("/sign-in?error=no-access");

  return (
    <>
      {/* ---------------------------------------------------------- hero */}
      <div data-tilt-zone className="m-hero overflow-x-clip">
        <header id="top" className="m-hero-grid">
          <div className="m-hero-copy">
            <Reveal>
              <p className="m-badge">
                <span className="m-badge-flag" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                DESIGNED FOR INDIAN SMEs
              </p>
            </Reveal>
            <Reveal delay={80}>
              <h1 className="m-hero-title">
                Work happens
                <br />
                in the field.
                <br />
                <span className="m-hero-accent">
                  Your HR
                  <br />
                  should too.
                </span>
              </h1>
            </Reveal>
            <Reveal delay={160}>
              <p className="m-hero-lede">
                A simple and powerful HRMS to manage your team, attendance, leaves, payroll and more — from one
                phone-first system.
              </p>
            </Reveal>
            <Reveal delay={240} className="m-hero-ctas">
              <Link href="/start" className="m-hero-btn m-btn-gradient">
                Start free trial
                <ArrowRight aria-hidden="true" className="size-[19px]" strokeWidth={2.4} />
              </Link>
              <a href={DEMO_MAILTO} className="m-hero-btn m-hero-btn-outline">
                <CalendarDays aria-hidden="true" className="size-[19px]" strokeWidth={2} />
                Book a demo
              </a>
            </Reveal>
            <Reveal delay={300}>
              <ul className="m-hero-ticks">
                {[`${DEFAULT_TRIAL_DAYS} days free`, "No credit card", "No setup fee"].map((t) => (
                  <li key={t}>
                    <span className="m-tick" aria-hidden="true">
                      <Check strokeWidth={3} />
                    </span>
                    {t}
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>

          <Reveal delay={200} className="m-hero-art">
            <HeroShowcase />
          </Reveal>
        </header>

        {/* ------------------------------------------------- module cards */}
        <section id="modules" aria-label="Modules" className="m-hero-modules">
          <Reveal>
            <FeatureCards />
          </Reveal>
        </section>
      </div>

      <TrustStrip />

      {/* ------------------------------------------------ operating loop */}
      <section id="how" className="m-shell py-24" aria-labelledby="how-heading">
        <Reveal className="mb-12 max-w-[640px]">
          <p className="m-eyebrow mb-3.5">THE OPERATING LOOP</p>
          <h2 id="how-heading" className="m-h2 mb-3.5">
            Five things that decide your day
          </h2>
          <p className="m-section-lede">
            Every morning starts with the same questions. FlowHRMS answers them before the first chai.
          </p>
        </Reveal>
        <Reveal delay={100}>
          <OperatingLoop />
        </Reveal>
      </section>

      {/* ------------------------------------------------------ evidence */}
      <section
        id="evidence"
        className="bg-[color:var(--m-navy)] px-7 py-24"
        aria-labelledby="evidence-heading"
      >
        <div className="mx-auto max-w-[1240px]">
          <Reveal className="mb-12 max-w-[620px]">
            <p className="m-eyebrow mb-3.5 text-[color:var(--m-amber)]">RESPECTFUL BY DESIGN</p>
            <h2 id="evidence-heading" className="m-h2 mb-3.5 text-[color:var(--m-cream)]">
              Evidence, not surveillance
            </h2>
            <p className="m-section-lede text-[color:var(--m-on-navy-2)]">
              Location is captured at check-in and check-out. Route tracking for field staff is
              opt-in, limited to working hours, and your team sees exactly what you see.
            </p>
          </Reveal>
          <Reveal delay={120}>
            <Evidence />
          </Reveal>
        </div>
      </section>

      {/* ----------------------------------------------------- use cases */}
      <section id="usecases" className="m-shell py-24" aria-labelledby="usecases-heading">
        <Reveal className="mb-11 max-w-[620px]">
          <p className="m-eyebrow mb-3.5">WHO RUNS ON FLOWHRMS</p>
          <h2 id="usecases-heading" className="m-h2 mb-3.5">
            Built for the way real teams work
          </h2>
          <p className="m-section-lede">
            Hardware counters, godowns, delivery fleets, field teams—phone-first for the people
            doing the work.
          </p>
        </Reveal>
        <Reveal delay={100}>
          <UseCases />
        </Reveal>
      </section>

      {/* ------------------------------------------------------- pricing */}
      <section id="pricing" className="m-shell pb-24" aria-labelledby="pricing-heading">
        <Reveal className="mb-10 max-w-[620px]">
          <p className="m-eyebrow mb-3.5">PRICING</p>
          <h2 id="pricing-heading" className="m-h2 mb-3.5">
            Three plans. Nothing hidden.
          </h2>
          <p className="m-section-lede">
            Each plan covers a set number of employees. Grow past it and you pay only for the extra people.
          </p>
        </Reveal>
        <Reveal delay={80}>
          <Pricing plans={await loadMarketingPlans()} />
        </Reveal>
      </section>

      <CtaBand />
    </>
  );
}

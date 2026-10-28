import Link from "next/link";
import { MarketingNav } from "@/components/marketing/MarketingNav";
import { marketingFontVariables } from "../marketing-fonts";
import "@/styles/marketing.css";
import "@/styles/marketing-home.css";
import { FlowHRMSLockup } from "@/components/brand/FlowHRMSWordmark";

/**
 * The homepage shell.
 *
 * Its own route group rather than a change to (marketing): the redesign
 * covers the homepage and sign-in, and the other marketing pages —
 * /product, /modules, /pricing, /demo — still speak the product's original
 * design language. Rewriting the shared layout would have wrapped them in
 * a header they were never designed for, which reads worse than a page
 * that is simply the older design throughout.
 *
 * `data-surface="marketing"` is the quarantine boundary: every rule in
 * marketing.css hangs off it, so the palette and typography here can never
 * reach the admin or employee surfaces.
 */
export default function HomeLayout({ children }: { children: React.ReactNode }) {
  return (
    <div data-surface="marketing" className={`${marketingFontVariables} min-h-dvh overflow-x-clip`}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[80] focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-[color:var(--m-navy)]"
      >
        Skip to content
      </a>

      <MarketingNav />

      <main id="main">{children}</main>

      <footer
        id="contact"
        aria-labelledby="footer-heading"
        className="bg-[color:var(--m-navy-deep)] px-7 pb-8 pt-14 text-[14px] text-[color:var(--m-on-navy-2)]"
      >
        <h2 id="footer-heading" className="sr-only">
          FlowHRMS links and contact
        </h2>
        <div className="mx-auto grid max-w-[1240px] gap-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1.2fr]">
          <div className="flex flex-col gap-3">
            <FlowHRMSLockup height={24} tone="dark" />
            <span className="font-[family-name:var(--m-font-head)] text-[11px] font-semibold uppercase tracking-[0.18em]">
              Align. Accelerate. Grow.
            </span>
            <p className="max-w-[30ch] leading-relaxed">Made for Indian SMEs. Phone-first.</p>
          </div>

          <nav aria-label="Product">
            <p className="m-footer-head">Product</p>
            <ul className="flex flex-col gap-2.5">
              <li><Link href="/#how" className="m-footer-link">Product overview</Link></li>
              <li><Link href="/#modules" className="m-footer-link">Modules</Link></li>
              <li><Link href="/#pricing" className="m-footer-link">Pricing</Link></li>
              <li><Link href="/start" className="m-footer-link">Start free trial</Link></li>
              <li><Link href="/sign-in" className="m-footer-link">Sign in</Link></li>
            </ul>
          </nav>

          {/* The public policy pages, also linked from the Google Play listing. */}
          <nav aria-label="Legal">
            <p className="m-footer-head">Legal</p>
            <ul className="flex flex-col gap-2.5">
              <li><Link href="/privacy-policy" className="m-footer-link">Privacy Policy</Link></li>
              <li><Link href="/terms" className="m-footer-link">Terms of Service</Link></li>
              <li><Link href="/delete-account" className="m-footer-link">Account Deletion</Link></li>
              <li><Link href="/data-safety" className="m-footer-link">Data Safety</Link></li>
            </ul>
          </nav>

          <div>
            <p className="m-footer-head">Contact</p>
            <ul className="flex flex-col gap-2.5">
              <li>
                <a href="mailto:help@flowacord.com" className="m-footer-link">
                  help@flowacord.com
                </a>
              </li>
              <li>
                <a href="tel:+918908888880" className="m-footer-link">
                  +91 89088 88880
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mx-auto mt-12 max-w-[1240px] border-t border-[rgba(201,195,240,0.18)] pt-6 text-[13px]">
          © {new Date().getFullYear()} Flowacord. All rights reserved.
        </div>
      </footer>
    </div>
  );
}

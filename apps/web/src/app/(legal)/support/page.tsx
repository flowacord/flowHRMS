import type { Metadata } from "next";
import { ButtonLink, FactGrid, LegalHero, LegalSection, List, TextLink } from "@/components/legal/LegalPage";
import { CONTROLLER } from "@/lib/consent/documents";
import { SITE } from "@/lib/legal/play-pages";

export const metadata: Metadata = {
  title: "Support",
  description: "How to get help with FlowHRMS on the web and on your phone: email, phone, signing in, and deleting your account.",
  alternates: { canonical: `${SITE}/support` },
};

/**
 * The support page the App Store and Google Play listings link to. Apple
 * asks for a support URL that leads to real contact details; this is it.
 * Public and sign-in free (proxy.ts), like the other legal pages.
 */
export default function SupportPage() {
  const phoneHref = `tel:${CONTROLLER.phone.replace(/\s+/g, "")}`;
  return (
    <article className="flex flex-col gap-8">
      <LegalHero
        eyebrow={`${CONTROLLER.product} by ${CONTROLLER.name}`}
        title="Support"
        lede={
          <>
            Help with {CONTROLLER.product} on the website and on your phone. Write to us or call, and a person at{" "}
            {CONTROLLER.name} will answer.
          </>
        }
      />

      <FactGrid
        facts={[
          {
            title: "Email",
            body: <TextLink href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</TextLink>,
          },
          {
            title: "Phone",
            body: <TextLink href={phoneHref}>{CONTROLLER.phone}</TextLink>,
          },
        ]}
      />

      <LegalSection id="before" title="Before you write">
        <p>These answer most questions:</p>
        <List>
          <li>
            <strong className="text-text-primary">Can&apos;t sign in?</strong> Use the email address or mobile number
            your company added you with. On the sign-in screen, tap <em>Forgot password</em> to set a new one.
          </li>
          <li>
            <strong className="text-text-primary">Check-in says you are not at a permitted place?</strong> Turn on
            precise location for {CONTROLLER.product} in your phone&apos;s settings, step outside or near a window,
            and tap <em>Refresh</em>. Your company decides the permitted places.
          </li>
          <li>
            <strong className="text-text-primary">Something in your record is wrong</strong> (attendance, leave,
            salary)? Ask your manager or HR first: your company manages its own records in {CONTROLLER.product}.
          </li>
          <li>
            <strong className="text-text-primary">Not getting notifications?</strong> Allow notifications for{" "}
            {CONTROLLER.product} in your phone&apos;s settings, then open the app once.
          </li>
        </List>
        <p>
          When you write, tell us your company&apos;s name, the email you sign in with, and what you were trying to
          do. Never send your password.
        </p>
      </LegalSection>

      <LegalSection id="privacy" title="Your data">
        <p>
          How {CONTROLLER.product} handles personal data is in the <TextLink href="/privacy-policy">Privacy Policy</TextLink>.
          To have your account and data deleted, use <em>Account → Delete account</em> in the app, or the{" "}
          <TextLink href="/delete-account">account deletion page</TextLink>.
        </p>
        <div className="flex flex-wrap gap-3">
          <ButtonLink href={`mailto:${CONTROLLER.email}`}>Email support</ButtonLink>
          <ButtonLink href="/delete-account" variant="outline">
            Delete my account
          </ButtonLink>
        </div>
      </LegalSection>
    </article>
  );
}

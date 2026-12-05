import type { Metadata } from "next";
import { ConfirmEmailForm } from "./ConfirmEmailForm";
import { FlowHRMSLockup } from "@/components/brand/FlowHRMSWordmark";
import { readEmailConfirmToken } from "@/lib/account/email-confirm";

// The link's token is in the address; keep it out of the Referer header.
export const metadata: Metadata = { title: "Confirm your email", referrer: "no-referrer" };

/**
 * Landing page for the link mailed to a new email. It works signed out.
 * Opening it only shows a button (a mail scanner that opens links changes
 * nothing); pressing it confirms. The page never says whether an email or
 * person exists: a link that doesn't check out gets one plain message.
 */
export default async function ConfirmEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const { t } = await searchParams;
  const token = typeof t === "string" && t.length > 0 && t.length <= 1000 ? t : undefined;
  const valid = token ? readEmailConfirmToken(token) !== null : false;
  return (
    <main
      data-surface="employee"
      className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col px-5 pb-10 pt-14"
    >
      <FlowHRMSLockup height={28} />
      <h1 className="mt-6 font-heading text-h1 text-text-primary">Confirm your email</h1>
      <div className="mt-7">
        <ConfirmEmailForm token={valid ? token : undefined} />
      </div>
    </main>
  );
}

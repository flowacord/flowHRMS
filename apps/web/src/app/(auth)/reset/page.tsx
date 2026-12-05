import type { Metadata } from "next";
import { ResetPasswordForm } from "./ResetPasswordForm";
import { FlowHRMSLockup } from "@/components/brand/FlowHRMSWordmark";

// The link's token is in the address; keep it out of the Referer header.
export const metadata: Metadata = { title: "Set a new password", referrer: "no-referrer" };

/**
 * Landing page for a reset link: the one Supabase emails (it signs the
 * person in, and the form updates the password), or one an admin sent on
 * WhatsApp, which carries `?t=<token>` and is checked on our side. The token
 * is only handed to the form; it is never shown or logged.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const { t } = await searchParams;
  const token = typeof t === "string" && t.length > 0 && t.length <= 200 ? t : undefined;
  return (
    <main
      data-surface="employee"
      className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col px-5 pb-10 pt-14"
    >
      <FlowHRMSLockup height={28} />
      <h1 className="mt-6 font-heading text-h1 text-text-primary">
        Set a new password
      </h1>
      <p className="mt-2 text-body text-text-secondary">
        Choose a password you haven&apos;t used elsewhere.
      </p>
      <div className="mt-7">
        <ResetPasswordForm token={token} />
      </div>
    </main>
  );
}

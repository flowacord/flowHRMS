import type { Metadata } from "next";
import Link from "next/link";
import { maskMobile } from "@flowhrms/validation";
import { requireSession } from "@/lib/authz/guard";
import { getDb } from "@/lib/db";
import { showMobileButton } from "@/lib/users/mobile-reveal";
import { MaskedMobile } from "@/components/users/MaskedMobile";
import { Alert } from "@/components/ui/Alert";
import { Card, CardHeader } from "@/components/ui/Card";
import { RequestNumberChangeForm } from "@/components/users/RequestNumberChangeForm";
import { AddEmailForm } from "@/components/users/AddEmailForm";
import { isHiddenSignInAddress } from "@/lib/auth/sign-in-identifier";
import { ChangePasswordForm } from "./ChangePasswordForm";

export const metadata: Metadata = { title: "Account" };

/**
 * The person's own sign-in: what they sign in with, and how to change it.
 *
 * Deliberately separate from Profile, which is their record inside the
 * company. This screen is the same for an employee, an owner and the
 * platform operator, because a password is personal rather than a role.
 */
export default async function AccountPage() {
  const session = await requireSession();
  const preview = session.source !== "supabase";
  // Only the masked number goes to the page; Show asks the server again.
  const phone = preview
    ? null
    : (await getDb().user.findUnique({ where: { id: session.user.id }, select: { phone: true } }))?.phone ?? null;
  // An open number-change request replaces the form (one at a time).
  const openChange = preview
    ? null
    : await getDb().mobileChangeRequest.findFirst({
        where: { userId: session.user.id, status: "PENDING" },
        select: { newPhone: true, reason: true, createdAt: true },
      });
  const canRequestChange = !preview && !session.support && session.source !== "support";
  // A mobile-only account signs in with a hidden address: it is never shown,
  // and the person may add a real email themselves (confirmed by a link).
  const noRealEmail = !session.user.email || isHiddenSignInAddress(session.user.email);
  const canAddEmail = !preview && !session.support && session.source !== "support" && noRealEmail;
  const canShowMobile = showMobileButton({
    session,
    targetUserId: session.user.id,
    hasPhone: Boolean(phone),
    screen: "account",
  });

  return (
    <div className="flex flex-col gap-4">
      <h1 className="mt-2 font-heading text-h1 text-text-primary">Account</h1>

      <Card>
        <CardHeader title="Sign-in" />
        <dl className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-secondary text-text-secondary">Email</dt>
            <dd className="text-body text-text-primary">
              {noRealEmail ? "Not added" : session.user.email}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-secondary text-text-secondary">Mobile</dt>
            <dd className="text-body text-text-primary">
              <MaskedMobile
                masked={maskMobile(phone)}
                userId={session.user.id}
                screen="account"
                tenantId={session.tenant.id}
                canShow={canShowMobile}
              />
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-secondary text-text-secondary">Signed in as</dt>
            <dd className="text-body text-text-primary">
              {session.user.displayName}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-caption text-text-secondary">
          {noRealEmail
            ? "You sign in with your mobile number."
            : "Your email is set by your company's admin. To change it, ask them — it is how your account is matched to you."}
        </p>
      </Card>

      {canAddEmail && (
        <Card>
          <CardHeader
            title="Add an email"
            meta="We send a link to it. It becomes your email, and a way to sign in, when you open it."
          />
          <AddEmailForm />
        </Card>
      )}

      {canRequestChange && (
        <Card>
          <CardHeader
            title="Request number change"
            meta="Your mobile number is how you sign in, so a change needs approval."
          />
          {openChange ? (
            <Alert variant="info" title="Waiting for approval.">
              Requested change to {maskMobile(openChange.newPhone)}. Your number stays the same until it is approved.
            </Alert>
          ) : (
            <RequestNumberChangeForm targetUserId={session.user.id} />
          )}
        </Card>
      )}

      <Card>
        <CardHeader
          title="Change password"
          meta="Prove the current one, choose a new one. You stay signed in here."
        />
        {preview ? (
          <Alert variant="info" title="Not available in the preview session.">
            Sign in with a real account to change its password.
          </Alert>
        ) : (
          <ChangePasswordForm />
        )}
      </Card>

      <Card>
        <CardHeader
          title="Privacy & consent"
          meta="What you agreed to, your choices, and requests about your data."
        />
        <Link
          href="/account/privacy"
          className="text-body text-brand-primary underline-offset-2 hover:underline"
        >
          Open Privacy &amp; consent
        </Link>
      </Card>
    </div>
  );
}

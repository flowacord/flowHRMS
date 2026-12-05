"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { confirmEmailAction } from "@/lib/account/email-actions";

const BAD = "This link has expired or isn't valid. Add your email again from your account.";

/** The button on the confirm page; `token` is absent when the link didn't check out. */
export function ConfirmEmailForm({ token }: { token?: string }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);

  if (result?.ok) {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="success" title="Your email is confirmed." live>
          You can now sign in with this email or your mobile number.
        </Alert>
        <Link href="/sign-in" className="text-body text-brand-primary underline-offset-2 hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }
  if (!token) return <Alert variant="error" title={BAD} />;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-body text-text-secondary">Press the button to add this email to your account.</p>
      {result && !result.ok ? <Alert variant="error" title={result.error ?? BAD} live /> : null}
      <Button
        size="lg"
        loading={pending}
        className="w-full sm:w-auto"
        onClick={() => startTransition(async () => setResult(await confirmEmailAction(token)))}
      >
        Confirm my email
      </Button>
    </div>
  );
}

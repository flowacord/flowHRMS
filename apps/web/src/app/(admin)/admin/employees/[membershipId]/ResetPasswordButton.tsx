"use client";

import { useState, useTransition } from "react";
import { KeyRound } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { createAdminResetLinkAction } from "@/lib/auth/password-reset-actions";

/**
 * "Reset password": makes a one-time link and opens WhatsApp with it typed
 * out for the person, as the invitation button does. Only drawn for someone
 * the server would let do it (rank rule plus the right to see the number);
 * the server checks again on the press. The link is never shown here.
 */
export function ResetPasswordButton({ membershipId, employeeName }: { membershipId: string; employeeName: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [openUrl, setOpenUrl] = useState<string | null>(null);
  const [emailed, setEmailed] = useState(false);

  function press() {
    setError(null);
    setOpenUrl(null);
    startTransition(async () => {
      const result = await createAdminResetLinkAction(membershipId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpenUrl(result.whatsappUrl);
      setEmailed(result.emailed);
      // Browsers may block a window opened after a wait; the link below is the fallback.
      window.open(result.whatsappUrl, "_blank", "noopener,noreferrer");
    });
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-heading text-h3 text-text-primary">Password</h2>
          <p className="mt-1 text-secondary text-text-secondary">
            Send {employeeName.split(/\s+/)[0]} a link on WhatsApp to set a new password. It works once, for 24 hours.
          </p>
        </div>
        <Button variant="outline" loading={pending} leadingIcon={<KeyRound aria-hidden="true" />} onClick={press}>
          Reset password
        </Button>
      </div>
      {error && (
        <div className="mt-4">
          <Alert variant="error" title="That didn't work">
            {error}
          </Alert>
        </div>
      )}
      {openUrl && (
        <p className="mt-4 text-secondary text-text-secondary">
          WhatsApp should have opened with the link ready; press send there.{emailed ? " It was also emailed to them." : ""}{" "}
          <a
            href={openUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-brand-primary underline-offset-2 hover:underline"
          >
            Open WhatsApp again
          </a>{" "}
          (that link keeps the same reset link; making another one stops this one working).
        </p>
      )}
    </Card>
  );
}

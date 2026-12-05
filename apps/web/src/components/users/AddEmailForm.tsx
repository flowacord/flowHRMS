"use client";

import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { requestEmailAction } from "@/lib/account/email-actions";

/**
 * "Add an email" on My account, for someone who joined with only a mobile
 * number. The link in the email makes it theirs; until then they see
 * "Check your inbox". The server's words are what is shown.
 */
export function AddEmailForm() {
  const [pending, startTransition] = useTransition();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  if (sentTo) {
    return (
      <div className="flex flex-col gap-3">
        <Alert variant="success" title="Check your inbox." live>
          We sent a link to {sentTo}. Your email is added when you open it. The link works for 24 hours.
        </Alert>
        <div>
          <Button type="button" variant="secondary" onClick={() => setSentTo(null)}>
            Use a different email
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await requestEmailAction(email);
          if (result.ok) setSentTo(email.trim().toLowerCase());
          else setError(result.error);
        });
      }}
    >
      <Input
        label="Email"
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={error ?? undefined}
      />
      <div className="mt-3">
        <Button type="submit" size="lg" loading={pending} className="w-full sm:w-auto">
          Send confirmation link
        </Button>
      </div>
    </form>
  );
}

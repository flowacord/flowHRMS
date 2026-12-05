"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fieldErrors, newPassword, PASSWORD_RULE, setPasswordSchema } from "@flowhrms/validation";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { completeResetAction } from "@/lib/auth/password-reset-actions";

/**
 * Completes a password reset. The recovery session comes from the link in
 * the email, which Supabase establishes before this page renders.
 *
 * With `token` (a link an admin sent) the password is set on the server and
 * the person then signs in; without it, today's Supabase recovery session.
 *
 * The rules are @flowhrms/validation's setPasswordSchema — the same
 * new-password rule as the invitation page, Account and the app.
 */

export function ResetPasswordForm({ token }: { token?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Named as the person types; the button waits for a valid, matching pair.
  const passwordProblem = password.length > 0 ? newPassword.safeParse(password).error?.issues[0]?.message : undefined;
  const check = setPasswordSchema.safeParse({ password, confirmPassword: confirm });
  // Only reported once the password itself is acceptable.
  const confirmProblem = check.success || confirm.length === 0 ? undefined : fieldErrors(check.error).confirmPassword;
  const ready = check.success;

  return (
    <form
      noValidate
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          if (token) {
            const result = await completeResetAction({ token, password });
            if (!result.ok) {
              setError(result.error);
              return;
            }
            router.replace("/sign-in");
            return;
          }
          let supabase;
          try {
            supabase = createSupabaseBrowserClient();
          } catch {
            setError("Sign-in isn't connected yet. Ask your admin.");
            return;
          }
          const { error: updateError } = await supabase.auth.updateUser({
            password,
          });
          if (updateError) {
            // Say what happened and what to do next.
            setError(
              "That link has expired or was already used. Ask for a new one.",
            );
            return;
          }
          router.replace("/");
        });
      }}
    >
      {error && (
        <div className="mb-3">
          <Alert variant="error" title={error} live>
            Go back to sign in and choose &ldquo;Forgot password&rdquo; again.
          </Alert>
        </div>
      )}

      <Input
        label="New password"
        type="password"
        required
        autoComplete="new-password"
        helper={PASSWORD_RULE}
        error={passwordProblem}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Input
        label="Confirm password"
        type="password"
        required
        autoComplete="new-password"
        error={confirmProblem}
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
      />

      <div className="mt-3">
        <Button
          type="submit"
          size="xl"
          loading={pending}
          disabled={!ready}
          disabledReason={
            !ready ? `Enter a matching password. ${PASSWORD_RULE}` : undefined
          }
        >
          Save password
        </Button>
      </div>
    </form>
  );
}
